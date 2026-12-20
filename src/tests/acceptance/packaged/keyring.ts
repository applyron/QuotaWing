import type { KeyringStore } from '../../../utils/keyringStore';
import { app } from 'electron';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createHash } from 'node:crypto';

// A per-launch test home contains synthetic credentials only. Keep the provider
// across restarts, independent of the database under test.
const profile = app.getPath('home');
if (
  process.env.QUOTAWING_PRIVATE_PID !== '1' ||
  path.dirname(profile) !== os.tmpdir() ||
  !/^quotawing-(?:test|e2e-home)-[a-zA-Z0-9]+$/u.test(path.basename(profile)) ||
  app.getPath('userData') !== path.join(profile, 'quotawing-e2e', 'userData')
) {
  throw Error('Private fixture home required');
}
const directory = path.join(app.getPath('userData'), 'fixture-vault');
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
let locked = false;
export function lock(value: boolean) {
  locked = value;
}
function file(service: string, account: string) {
  if (locked) throw Error('Locked');
  return path.join(
    directory,
    createHash('sha256')
      .update(JSON.stringify([service, account]))
      .digest('hex'),
  );
}
export const testKeyring: KeyringStore = {
  async getPassword(s, a) {
    const target = file(s, a);
    return fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
  },
  async setPassword(s, a, p) {
    fs.writeFileSync(file(s, a), p, { mode: 0o600 });
  },
  async deletePassword(s, a) {
    fs.rmSync(file(s, a), { force: true });
    return true;
  },
  async findCredentials() {
    if (locked) throw Error('Locked');
    return [];
  },
};
