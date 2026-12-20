export function createArchiveLookupPath(segments: string[], platform?: NodeJS.Platform): string;

export function normalizeArchiveListEntry(
  entry: string,
  platform?: NodeJS.Platform,
): {
  lookupPath: string;
  portablePath: string;
};
