import { afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-tests-'));
const testAppData = path.join(testHome, 'appdata');

fs.mkdirSync(testAppData, { recursive: true });

process.env.QUOTAWING_TEST_HOME = testHome;
process.env.HOME = testHome;
process.env.CODEX_HOME = path.join(testHome, '.codex');
fs.mkdirSync(process.env.CODEX_HOME, { mode: 0o700 });
process.env.USERPROFILE = testHome;
process.env.APPDATA = testAppData;
process.env.LOCALAPPDATA = testAppData;
process.env.XDG_CONFIG_HOME = path.join(testHome, '.config');
process.env.XDG_CACHE_HOME = path.join(testHome, '.cache');
process.env.XDG_DATA_HOME = path.join(testHome, '.local', 'share');
afterAll(() => fs.rmSync(testHome, { recursive: true, force: true, maxRetries: 3 }));
