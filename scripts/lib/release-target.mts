// Only publish architectures with an exercised installer and native modules.
export function assertReleaseTarget(platform: string, arch: string) {
  if ((platform !== 'linux' && platform !== 'win32') || arch !== 'x64')
    throw new Error(`Unsupported release target: ${platform}-${arch}`);
}

export function releaseVersion(
  current: string,
  previousTag: string | undefined,
  commits: string[],
  scope: string,
) {
  if (!['auto', 'patch', 'minor', 'major'].includes(scope)) throw Error('Unknown release scope');
  if (!previousTag) {
    if (current !== '1.0.0') throw Error('Expected 1.0.0 for the first release');
    return current;
  }
  if (previousTag !== 'v' + current || !/^\d+\.\d+\.\d+$/.test(current))
    throw Error('Tag and package version differ');
  if (!commits.length) throw Error('No new commits to release');
  const breaking = commits.some((message) =>
    /^\w+(?:\([^\n)]*\))?!: |^BREAKING[ -]CHANGE: /m.test(message),
  );
  const feature = commits.some((message) => /^feat(?:\([^\n)]*\))?: /.test(message));
  const increment = scope === 'auto' ? (breaking ? 'major' : feature ? 'minor' : 'patch') : scope;
  const [major, minor, patch] = current.split('.').map(Number);
  if (increment === 'major') return `${major + 1}.0.0`;
  if (increment === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}
