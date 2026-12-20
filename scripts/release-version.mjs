import { execFileSync } from 'node:child_process';
import { releaseVersion } from './lib/release-target.mts';
import manifest from '../package.json' with { type: 'json' };

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const previous = git('tag', '--list', 'v*', '--sort=-version:refname')
  .split('\n')
  .find((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
if (previous) git('merge-base', '--is-ancestor', previous, 'HEAD');
const commits = previous
  ? git('log', '-z', '--format=%B', previous + '..HEAD')
      .split('\0')
      .filter(Boolean)
  : [];
console.log(releaseVersion(manifest.version, previous, commits, process.argv[2] ?? 'auto'));
