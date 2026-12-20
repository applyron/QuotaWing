import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { writePrivateFileAtomically } from '../../utils/privateAtomicFile';
import type { Installation } from './linux';

const marker = '# QuotaWing launcher';
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
const exists = (file: string) => !!fs.lstatSync(file, { throwIfNoEntry: false });
const original = (file: string) =>
  path.join(path.dirname(file), '.quotawing-original-' + path.basename(file));
function signed(text: string) {
  const hash = createHash('sha256').update(text).digest('hex');
  return text.replace(marker + '\n', marker + '\n# sha256 ' + hash + '\n');
}
function ours(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 66000) return false;
  const text = fs.readFileSync(file, 'utf8');
  const body = text.replace(/^# sha256 [a-f0-9]{64}\n/m, '');
  return body !== text && signed(body) === text;
}

// Keep originals next to their launchers so relative symlinks retain their meaning.
function installFile(file: string, text: string, mode: number) {
  text = signed(text);
  const backup = original(file);
  if (ours(file) && fs.readFileSync(file, 'utf8') === text) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const replace = exists(file) && !ours(file);
  if (replace && exists(backup)) throw Error('Launcher was edited');
  if (replace) fs.renameSync(file, backup);
  try {
    writePrivateFileAtomically(file, text);
    fs.chmodSync(file, mode);
  } catch (error) {
    if (replace) fs.renameSync(backup, file);
    throw error;
  }
}
function restore(file: string) {
  if (!ours(file)) return;
  if (exists(original(file))) fs.renameSync(original(file), file);
  else fs.rmSync(file, { force: true });
}

export function linuxLocations() {
  let desktop = path.join(os.homedir(), 'Desktop');
  try {
    const dir = execFileSync('/usr/bin/xdg-user-dir', ['DESKTOP'], {
      encoding: 'utf8',
      timeout: 1500,
    }).trim();
    if (path.isAbsolute(dir)) desktop = dir;
  } catch {
    /* Fall back to the standard directory. */
  }
  return {
    bin: path.join(os.homedir(), '.local', 'bin'),
    menu: path.join(
      process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'),
      'applications',
      'chatgpt.desktop',
    ),
    desktop,
    system: '/usr/share/applications/chatgpt.desktop',
  };
}

type Locations = ReturnType<typeof linuxLocations>;
function shortcuts(loc: Locations) {
  const entries = [loc.menu];
  if (fs.existsSync(loc.desktop))
    for (const name of fs.readdirSync(loc.desktop)) {
      if (!name.startsWith('.') && name.endsWith('.desktop'))
        entries.push(path.join(loc.desktop, name));
    }
  return entries;
}
export function uninstallLaunchers(loc: Locations) {
  for (const file of [
    ...shortcuts(loc),
    path.join(loc.bin, 'chatgpt'),
    path.join(loc.bin, 'codex'),
  ])
    restore(file);
}

export function installLaunchers(
  loc: Locations,
  dir: string,
  install: Installation,
  home: string,
  executable: string,
) {
  const chat = path.join(loc.bin, 'chatgpt');
  const codex = path.join(loc.bin, 'codex');
  const wrapper = path.join(dir, 'codex');
  const relay = path.join(dir, 'desktopRelay.cjs');
  // Never route custom profiles, authentication, automation or explicit remote
  // transports through a different session.
  const common = `#!/bin/sh
${marker}
if [ -x ${quote(executable)} ] && [ -x ${quote(wrapper)} ] && [ -r ${quote(relay)} ] && [ "${'${CODEX_HOME:-$HOME/.codex}'}" = ${quote(home)} ]; then
`;
  const fallback = (file: string, system: string) => `fi
if [ -x ${quote(original(file))} ]; then exec ${quote(original(file))} "$@"; fi
exec ${quote(system)} "$@"
`;
  const simpleScript = (file: string) => {
    const stat = fs.lstatSync(file);
    return (
      stat.isFile() &&
      stat.size < 4096 &&
      /^#!\/bin\/sh\nexec \/[^\n]+ "\$@"\n?$/.test(fs.readFileSync(file, 'utf8'))
    );
  };
  if (
    exists(chat) &&
    !ours(chat) &&
    !simpleScript(chat) &&
    (!fs.lstatSync(chat).isSymbolicLink() || fs.realpathSync(chat) !== install.launcher)
  )
    return false;
  installFile(
    chat,
    common +
      `  export CODEX_CLI_PATH=${quote(wrapper)}
  exec ${quote(install.launcher)} "$@"
` +
      fallback(chat, install.launcher),
    0o700,
  );
  let complete = true;
  for (const file of shortcuts(loc)) {
    try {
      if (ours(file)) continue;
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      const source = stat ? file : loc.system;
      if (
        !fs.existsSync(source) ||
        !fs.statSync(source).isFile() ||
        fs.statSync(source).size > 65536
      )
        continue;
      if (
        stat?.isSymbolicLink() &&
        fs.existsSync(loc.menu) &&
        fs.realpathSync(file) === fs.realpathSync(loc.menu)
      )
        continue;
      const text = fs.readFileSync(source, 'utf8');
      if (text.includes(marker)) {
        complete = false;
        continue;
      }
      const rewritten = text.replace(
        /^Exec=(?:"?(?:chatgpt|\/usr\/bin\/chatgpt|\/opt\/chatgpt\/chatgpt)"?)(?=\s|$)/gm,
        () => 'Exec="' + chat.replace(/["\\$`]/g, '\\$&').replaceAll('%', '%%') + '"',
      );
      if (text !== rewritten) installFile(file, marker + '\n' + rewritten, 0o755);
    } catch {
      complete = false;
    }
  }
  if (
    exists(codex) &&
    !ours(codex) &&
    (!fs.lstatSync(codex).isSymbolicLink() || fs.realpathSync(codex) !== install.cli)
  )
    return false;
  if (install.cli === codex) return false;
  installFile(
    codex,
    common +
      `  case "$1" in
    app-server|exec-server|login|logout|mcp|mcp-server|sandbox|debug|completion|help|update|app|apply|a|cloud|features|plugin|--help|-h|--version|-V) ;;
    *)
      if [ -z "$CODEX_THREAD_ID" ] && [ -z "$CODEX_CLI_PATH" ]; then
        exec ${[install.node, relay, install.cli, install.desktop].map(quote).join(' ')} --terminal "$@"
      fi ;;
  esac
` +
      fallback(codex, install.cli),
    0o700,
  );
  return complete;
}
