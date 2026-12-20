import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { z } from 'zod';

const repository = 'ahmetfarukturkoglu/QuotaWing';
const api = 'https://api.github.com/repos/' + repository + '/releases/latest';
const stable = /^v(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
const release = z.object({
  draft: z.literal(false),
  prerelease: z.literal(false),
  tag_name: z.string().regex(stable),
  assets: z.array(z.object({ name: z.string() }).passthrough()),
});
const binary = z.object({
  size: z
    .int()
    .positive()
    .max(512 * 1024 * 1024),
  state: z.literal('uploaded'),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  browser_download_url: z.string(),
});

export type PackageKind = 'exe' | 'zip' | 'deb';
export function selectRelease(raw: unknown, current: string, kind: PackageKind) {
  const data = release.parse(raw);
  const version = data.tag_name.slice(1);
  if (!stable.test('v' + current)) throw Error('Invalid installed version');
  const parts = current.split('.').map(Number);
  const difference = version
    .split('.')
    .map((n, i) => Number(n) - parts[i])
    .find((n) => n !== 0);
  if (!difference || difference < 0) return null;
  const suffix = kind === 'exe' ? 'windows_x64_setup.exe' : 'linux_x64.' + kind;
  const name = 'QuotaWing_' + version + '_' + suffix;
  const url =
    'https://github.com/' + repository + '/releases/download/' + data.tag_name + '/' + name;
  const matches = data.assets.filter((asset) => asset.name === name);
  if (matches.length !== 1) throw Error('Missing or ambiguous package');
  const asset = binary.parse(matches[0]);
  if (asset.browser_download_url !== url) throw Error('Unexpected package URL');
  return { name, url, version, kind, size: asset.size, digest: asset.digest };
}
export type Release = NonNullable<ReturnType<typeof selectRelease>>;

export async function latestRelease(current: string, kind: PackageKind) {
  const response = await fetch(api, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'QuotaWing' },
  });
  if (!response.ok) throw Error('Release lookup failed');
  return selectRelease(await response.json(), current, kind);
}

async function fetchPackage(url: string, signal: AbortSignal) {
  let response = await fetch(url, { redirect: 'manual', signal });
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get('location');
    await response.body?.cancel();
    const target = new URL(location ?? '');
    if (
      ![
        'https://release-assets.githubusercontent.com',
        'https://objects.githubusercontent.com',
      ].includes(target.origin) ||
      target.username ||
      target.password
    )
      throw Error('Unexpected download origin');
    response = await fetch(target, { redirect: 'error', signal });
  }
  if (response.status !== 200 || !response.body) throw Error('Package unavailable');
  return response.body.getReader();
}

export async function downloadPackage(
  asset: Release,
  file: string,
  signal: AbortSignal,
  progress: (value: number) => void,
) {
  const reader = await fetchPackage(asset.url, signal);
  let size = 0;
  try {
    const handle = await open(file, 'wx', 0o600);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > asset.size) throw Error('Package too large');
        await handle.writeFile(value);
        progress(Math.floor((size * 100) / asset.size));
      }
    } finally {
      await handle.close();
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (size !== asset.size) throw Error('Incomplete download');
  await verifyPackage(asset, file);
}

export async function verifyPackage(asset: Release, file: string) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    size += chunk.length;
    hash.update(chunk);
  }
  if (size !== asset.size || 'sha256:' + hash.digest('hex') !== asset.digest)
    throw Error('Package integrity check failed');
}
