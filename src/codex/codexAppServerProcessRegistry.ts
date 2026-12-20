const ownedCodexAppServerPids = new Set<number>();

export function registerOwnedCodexAppServerProcess(pid: number | undefined): void {
  if (typeof pid === 'number' && Number.isFinite(pid)) {
    ownedCodexAppServerPids.add(pid);
  }
}

export function unregisterOwnedCodexAppServerProcess(pid: number | undefined): void {
  if (typeof pid === 'number' && Number.isFinite(pid)) {
    ownedCodexAppServerPids.delete(pid);
  }
}

export function isOwnedCodexAppServerProcess(pid: number): boolean {
  return ownedCodexAppServerPids.has(pid);
}
