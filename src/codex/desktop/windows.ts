import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import type { Installation } from './linux';

const run = promisify(execFile);
const options = { timeout: 8000, windowsHide: true, maxBuffer: 65536 };
function powershell(script: string, input = '') {
  return new Promise<string>((resolve, reject) => {
    const exe = path.join(
      process.env.SystemRoot!,
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    const child = execFile(
      exe,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop';[Console]::InputEncoding=[Text.Encoding]::UTF8;[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
          script,
      ],
      options,
      (err, stdout) => {
        if (err) reject(Error('Desktop inspection failed'));
        else resolve(stdout.replace(/^\uFEFF/, '').trim());
      },
    );
    child.stdin?.on('error', () => reject(Error('Inspection closed')));
    child.stdin?.end(input);
  });
}

export function windowsDirectory(home: string) {
  const profile = createHash('sha256').update(home).digest('hex').slice(0, 16);
  const directory = path.join(process.env.LOCALAPPDATA!, 'QuotaWing', 'runtime', profile);
  fs.mkdirSync(directory, { recursive: true });
  if (!fs.lstatSync(directory).isDirectory()) throw Error('Unexpected runtime link');
  return directory;
}

export async function detectWindows(cli: string): Promise<Installation | null> {
  if (!path.isAbsolute(cli) || !cli.toLowerCase().endsWith('.exe')) return null;
  const roots = [path.join(process.env.LOCALAPPDATA!, 'Programs'), process.env.ProgramFiles!];
  const candidates = roots.flatMap((root) =>
    ['ChatGPT', 'Codex'].map((name) => path.join(root, name, name + '.exe')),
  );
  const packages = await powershell(
    "Get-AppxPackage | Where-Object { $_.Name -in 'OpenAI.Codex','OpenAI.ChatGPT-Desktop' } | ForEach-Object { $_.InstallLocation }",
  ).catch(() => '');
  for (const root of packages.split(/\r?\n/).filter(Boolean)) {
    for (const name of ['ChatGPT.exe', 'Codex.exe']) candidates.push(path.join(root, 'app', name));
  }
  const desktop = candidates.find(
    (file) =>
      fs.existsSync(file) && fs.existsSync(path.join(path.dirname(file), 'resources', 'node.exe')),
  );
  if (!desktop || !fs.existsSync(path.join(process.resourcesPath, 'desktop-launcher.exe')))
    return null;
  const node = path.join(path.dirname(desktop), 'resources', 'node.exe');
  const system = fs.realpathSync.native(cli);
  if (system.toLowerCase().startsWith(path.dirname(node).toLowerCase() + path.sep)) return null;
  const version = (await run(system, ['--version'], options)).stdout.match(
    /^codex-cli (\S+)\s*$/,
  )?.[1];
  const help = (await run(system, ['app-server', '--help'], options)).stdout;
  if (!version || !help.includes('--ws-token-sha256') || !help.includes('capability-token'))
    return null;
  return { launcher: desktop, desktop, node, cli: system, version };
}

export async function windowsDesktops(desktop: string) {
  const result = await powershell(
    `
 $exe=[Console]::In.ReadToEnd()
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe' OR Name='Codex.exe'" | Where-Object {
 $_.ExecutablePath -eq $exe -and $_.CommandLine -notmatch ' --type=' -and
 (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid -eq $sid
 } | ForEach-Object { $_.ProcessId }
 `,
    desktop,
  );
  return result
    .split(/\s+/)
    .map(Number)
    .filter((pid) => pid > 0 && Number.isSafeInteger(pid));
}

// The relay stores only DPAPI ciphertext. Neither the bearer nor the
// unprotected descriptor appears in a command line or a log.
export function protectListener(pid: number, port: number, token: string) {
  return powershell(
    'ConvertFrom-SecureString (ConvertTo-SecureString ([Console]::In.ReadToEnd()) -AsPlainText -Force)',
    JSON.stringify({ pid, port, token }),
  );
}

export async function windowsEndpoint(dir: string, install: Installation, desktops: number[]) {
  if (desktops.length !== 1) return null;
  const descriptors = fs.readdirSync(dir).filter((name) => /^server-\d+$/.test(name));
  const matches = [];
  for (const descriptor of descriptors) {
    const file = path.join(dir, descriptor);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 8192) continue;
    const pid = Number(descriptor.slice(7));
    try {
      process.kill(pid, 0);
      const result = await powershell(
        `
 $a=[Console]::In.ReadToEnd() | ConvertFrom-Json
 $desc=[Net.NetworkCredential]::new('',(ConvertTo-SecureString $a.secret)).Password | ConvertFrom-Json
 if ($desc.pid -ne $a.pid) {exit 1}
 $tcp=@(Get-NetTCPConnection -State Listen -LocalPort $desc.port)
 if ($tcp.Count -ne 1 -or $tcp[0].LocalAddress -ne '127.0.0.1' -or $tcp[0].OwningProcess -ne $a.pid) {exit 1}
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $id=$a.pid
 $child=[datetime]::MaxValue
 for ($i=0;$i -lt 10;$i++) {
 $p=Get-CimInstance Win32_Process -Filter "ProcessId=$id"
 if (!$p -or $p.CreationDate -gt $child -or (Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid).Sid -ne $sid) {exit 1}
 if ($i -eq 0) {
 if ($p.ExecutablePath -ne $a.cli) {exit 1}
 $start=$p.CreationDate.Ticks.ToString()
 }
 if ($i -eq 1 -and $p.ExecutablePath -ne $a.node) {exit 1}
 if ($i -eq 2 -and $p.ExecutablePath -ne $a.wrapper) {exit 1}
 if ($id -eq $a.owner -and $i -ge 3 -and $p.ExecutablePath -eq $a.desktop) {
 @{token=$desc.token;port=$desc.port;start=$start;ownerStart=$p.CreationDate.ToUniversalTime().Ticks.ToString()} | ConvertTo-Json -Compress
 exit 0
 }
 $child=$p.CreationDate
 $id=$p.ParentProcessId
 }
 exit 1`,
        JSON.stringify({
          ...install,
          pid,
          owner: desktops[0],
          wrapper: path.join(dir, 'codex.exe'),
          secret: fs.readFileSync(file, 'utf8'),
        }),
      );
      const { port, token, start, ownerStart } = JSON.parse(result);
      if (
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        !/^\w{64}$/.test(token) ||
        !/^\d+$/.test(start)
      )
        continue;
      matches.push({
        address: 'ws://127.0.0.1:' + port,
        token: String(token),
        instance: [desktops[0], pid, start, ownerStart].join('/'),
      });
    } catch {
      continue;
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

export async function closeWindowsOwner(
  pid: number,
  started: string,
  desktop: string,
  force: boolean,
) {
  await powershell(
    `
 $a=[Console]::In.ReadToEnd()|ConvertFrom-Json
 $p=Get-Process -Id $a.pid
 $null=$p.Handle
 if ($p.Path -ne $a.desktop -or $p.StartTime.ToUniversalTime().Ticks.ToString() -ne $a.started) {exit 1}
 if ($a.force) {$p.Kill()} else {$null=$p.CloseMainWindow()}
 `,
    JSON.stringify({ pid, started, desktop, force }),
  );
}
