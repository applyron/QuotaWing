import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LocalHistory } from '../../protection/history';
const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('../../config/managerBrand', () => ({ getManagerStorageDir: () => home.dir }));
const minute = 60000;
const start = new Date(2026, 0, 10, 10, 0).getTime();
let time = start;
let history: LocalHistory;
const id = 'private-account';
function record(
  offset: number,
  used: number,
  reset = start + 300 * minute,
  key = id,
  planType = 'plus',
) {
  time = start + offset * minute;
  history.record(key, {
    lastUpdatedAt: time,
    session: { state: 'ready' },
    quota: {
      limitId: 'codex',
      planType,
      limitName: null,
      credits: null,
      primary: { usedPercent: used, resetsAt: reset, windowDurationMins: 300 },
      secondary: {
        usedPercent: used / 2,
        resetsAt: start + 10080 * minute,
        windowDurationMins: 10080,
      },
    },
  });
}
const read = () => history.control({ type: 'read', id }).rows;
beforeEach(() => {
  home.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-history-'));
  time = start;
  vi.spyOn(Date, 'now').mockImplementation(() => time);
  history = new LocalHistory();
  history.start();
});
afterEach(() => {
  history.stop();
  vi.restoreAllMocks();
  fs.rmSync(home.dir, { recursive: true, force: true });
});

it('is opt-in and never joins separate windows, plans or accounts', () => {
  record(0, 10);
  expect(read()).toEqual([]);
  expect(fs.readdirSync(home.dir)).toEqual([]);
  history.control({ type: 'set', days: 7 });
  record(1, 50);
  record(2, 60);
  record(3, 80, start + 300 * minute, 'other');
  record(4, 90, start + 300 * minute, 'other');
  record(5, 99, start + 301 * minute);
  record(6, 100, start + 301 * minute, 'private-account', 'business');
  expect(read()[0]).toMatchObject({ day: 10, week: 10, peak: 10, estimate: null, renewals: 0 });
  expect(read()[1]).toMatchObject({ day: 24.5, week: 24.5, peak: 10, estimate: null });
  expect(fs.readFileSync(path.join(home.dir, 'quota-history.db')).includes(id)).toBe(false);
  history.forget(id);
  expect(read()).toEqual([]);
  expect(history.control({ type: 'read', id: 'other' }).rows[0].day).toBe(10);
});
it('requires enough recent declines for an estimate and drops it after expiry or reset', () => {
  history.control({ type: 'set', days: 30 });
  record(1, 10);
  record(6, 15);
  record(11, 20);
  expect(read()[0].estimate).toBeNull();
  record(16, 25);
  expect(read()[0].estimate).toEqual(start + 91 * minute);
  time += 10 * minute;
  expect(read()[0].estimate).toBeNull();
  record(301, 89, start + 600 * minute);
  expect(read()[0]).toMatchObject({ renewals: 1, day: 15, estimate: null });
  record(303, 92, start + 600 * minute);
  expect(read()[0]).toMatchObject({ day: 18, renewals: 1, week: 18 });
  time += 24 * 60 * minute;
  expect(read()[0]).toMatchObject({ day: 0, week: 18 });
  history.stop();
  history.start();
  expect(read()[0].daily[0]).toMatchObject({ drop: 18, renewals: 1, peak: 10 });
  time += 7 * 24 * 60 * minute;
  expect(read()[0]).toMatchObject({ day: 0, week: 0 });
  expect(read()[0].daily).toHaveLength(1);
  history.control({ type: 'set', days: 7 });
  expect(read()).toEqual([]);
});
it('ignores late observations and clears baselines on erasure or disabling', () => {
  history.control({ type: 'set', days: 90 });
  record(10, 20);
  record(5, 5);
  record(15, 30);
  expect(read()[0].day).toBe(10);
  history.control({ type: 'clear' });
  expect(read()).toEqual([]);
  record(17, 60);
  expect(read()[0].day).toBe(0);
  history.control({ type: 'set', days: 0 });
  history.control({ type: 'set', days: 30 });
  expect(read()).toEqual([]);
});
