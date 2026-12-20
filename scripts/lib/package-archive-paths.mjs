import path from 'node:path';

function archivePathApi(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

export function createArchiveLookupPath(segments, platform = process.platform) {
  return archivePathApi(platform).join(...segments);
}

export function normalizeArchiveListEntry(entry, platform = process.platform) {
  const lookupPath = entry.replace(/^[\\/]+/u, '');
  return {
    lookupPath,
    portablePath: platform === 'win32' ? lookupPath.replaceAll('\\', '/') : lookupPath,
  };
}
