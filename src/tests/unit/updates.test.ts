import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { downloadPackage, selectRelease, verifyPackage } from '@/updates/release';
import { replacePortable } from '@/updates/portable';

const payload = 'verified';
const name = 'QuotaWing_1.10.0_linux_x64.zip';
const asset = {
  name,
  state: 'uploaded',
  size: payload.length,
  digest: 'sha256:' + createHash('sha256').update(payload).digest('hex'),
  browser_download_url:
    'https://github.com/ahmetfarukturkoglu/QuotaWing/releases/download/v1.10.0/' + name,
};
const release = { draft: false, prerelease: false, tag_name: 'v1.10.0', assets: [asset] };
const selected = selectRelease(release, '1.9.0', 'zip')!;
const temp = () => mkdtempSync(path.join(process.env.QUOTAWING_TEST_HOME!, 'update-'));
afterEach(() => vi.unstubAllGlobals());

it('offers only a newer stable release with one matching, bounded GitHub asset', () => {
  expect(selected.version).toBe('1.10.0');
  for (const current of ['1.10.0', '2.0.0'])
    expect(selectRelease(release, current, 'zip')).toBeNull();
  expect(() => selectRelease(release, '1.0.0', 'exe')).toThrow();
  for (const change of [
    { draft: true },
    { prerelease: true },
    { tag_name: 'v2.0.0-beta' },
    { assets: [asset, asset] },
    ...[
      { digest: null },
      { size: 2 ** 30 },
      { browser_download_url: 'https://example.org/' + name },
    ].map((patch) => ({ assets: [{ ...asset, ...patch }] })),
  ]) {
    expect(() => selectRelease({ ...release, ...change }, '1.0.0', 'zip')).toThrow();
  }
});

it('rejects redirected, truncated and modified downloads, including changes before installation', async () => {
  const dir = temp();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(Response.redirect('https://example.org'))
    .mockResolvedValueOnce(new Response('short'))
    .mockResolvedValueOnce(new Response('tampered'))
    .mockResolvedValueOnce(new Response(payload));
  vi.stubGlobal('fetch', fetchMock);
  const download = (id: string) =>
    downloadPackage(selected, path.join(dir, id), new AbortController().signal, vi.fn());
  await expect(download('redirect')).rejects.toThrow('origin');
  await expect(download('short')).rejects.toThrow('Incomplete');
  await expect(download('bad')).rejects.toThrow('integrity');
  await download('good');
  const file = path.join(dir, 'good');
  writeFileSync(file, 'tampered');
  await expect(verifyPackage(selected, file)).rejects.toThrow('integrity');
});

it.runIf(process.platform === 'linux')(
  'defers a busy ZIP swap and restores the previous installation on relaunch failure',
  async () => {
    const dir = temp();
    const folder = (label: string) => {
      const root = path.join(dir, label);
      mkdirSync(path.join(root, 'resources'), { recursive: true });
      writeFileSync(path.join(root, 'quotawing'), label, { mode: 0o700 });
      for (const file of ['app.asar', 'LICENSE', 'THIRD_PARTY_NOTICES.txt'])
        writeFileSync(path.join(root, 'resources', file), label);
      return root;
    };
    const root = folder('old');
    const archive = path.join(dir, 'update.zip');
    execFileSync('bsdtar', ['--format=zip', '-cf', archive, '-C', folder('new'), '.']);
    const installed = () => readFileSync(path.join(root, 'quotawing'), 'utf8');
    expect(await replacePortable(root, archive, vi.fn(), () => false)).toBe(false);
    expect(installed()).toBe('old');
    await expect(
      replacePortable(
        root,
        archive,
        () => {
          throw Error('relaunch');
        },
        () => true,
      ),
    ).rejects.toThrow('relaunch');
    expect(installed()).toBe('old');
    expect(await replacePortable(root, archive, vi.fn(), () => true)).toBe(true);
    expect(installed()).toBe('new');
  },
);
