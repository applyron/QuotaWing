import fs from 'node:fs';
import path from 'node:path';

// The renderer bundles JavaScript and CSS, so pruning node_modules also
// removes their licenses. Collect notices from the locked dependency tree.
export function writeNotices(buildPath: string, keyring: string) {
  const { packages } = JSON.parse(fs.readFileSync('package-lock.json', 'utf8')) as {
    packages: Record<string, { version: string; dev?: boolean }>;
  };
  const supplemental = (name: string) => path.join('config', 'forge', 'licenses', name + '.txt');
  const groups = new Map<string, string[]>();
  for (const [dir, item] of Object.entries(packages)) {
    const name = dir.split('node_modules/').at(-1)!;
    if (!name || (item.dev && !['tailwindcss', 'tw-animate-css'].includes(name))) continue;
    if (/^(?:@types\/|@typescript\/|typescript$)/.test(name)) continue;
    const binary = name.startsWith('@napi-rs/keyring-');
    if (binary && name !== keyring) continue;
    const root = binary ? path.join(buildPath, dir) : dir;
    const files = fs
      .readdirSync(root)
      .filter((file) => /^(licen[sc]e|copying|notice)/i.test(file))
      .sort();
    const text = (files.length ? files.map((file) => path.join(root, file)) : [supplemental(name)])
      .map((file) => fs.readFileSync(file, 'utf8').trim())
      .join('\n\n');
    if (!text) throw Error('Missing license for ' + name);
    const names = groups.get(text) ?? [];
    names.push(name + '@' + item.version);
    groups.set(text, names);
  }
  const notices = ['shadcn/ui\n' + fs.readFileSync(supplemental('shadcn'), 'utf8').trim()];
  for (const [text, names] of groups) notices.push(names.join(', ') + '\n' + text);
  fs.writeFileSync(
    path.join(buildPath, '..', 'THIRD_PARTY_NOTICES.txt'),
    notices.join('\n\n----------------------------------------\n\n') + '\n',
  );
}
