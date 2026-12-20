import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { getManagerStorageDir } from '../config/managerBrand';
import { historyDays, type HistoryAction, type HistoryResult } from '../types/protection';
import { QUOTA_MAX_AGE_MS, readCodexQuota, type QuotaSource } from '../codex/codexQuota';

const day = 86400000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
type Sample = {
  at: number;
  left: number;
  reset: number;
  scope: string;
  drop: number;
  renewal: number;
  epoch: number;
};
function summarizeHistory(minutes: number, samples: Sample[], now: number) {
  let daily = 0,
    week = 0,
    renewals = 0,
    estimate: number | null = null;
  const hours = Array<number>(24).fill(0);
  for (const s of samples) {
    if (s.at <= now - 7 * day || s.at > now) continue;
    if (s.at > now - day) daily += s.drop;
    week += s.drop;
    renewals += s.renewal;
    hours[new Date(s.at).getHours()] += s.drop;
  }
  const peak = week > 0 ? hours.indexOf(Math.max(...hours)) : null;
  const recent = samples.slice(-12);
  const last = recent.at(-1);
  if (
    last &&
    last.at <= now &&
    now - last.at < QUOTA_MAX_AGE_MS &&
    last.left > 0 &&
    last.reset > now
  ) {
    const same = recent.filter(
      (s) => s.scope === last.scope && s.reset === last.reset && s.epoch === last.epoch,
    );
    const first = same[0];
    const duration = last.at - first.at;
    if (
      same.length >= 4 &&
      duration >= 15 * 60000 &&
      same.slice(1).every((s, i) => s.drop > 0 && s.at - same[i].at <= 15 * 60000)
    ) {
      const projected = last.at + (last.left * duration) / (first.left - last.left);
      if (projected > now && projected < last.reset) estimate = Math.ceil(projected);
    }
  }
  return {
    minutes,
    day: Math.round(daily * 10) / 10,
    week: Math.round(week * 10) / 10,
    renewals,
    peak,
    estimate,
  };
}

// Separate from codex.db so automatic recovery cannot resurrect erased activity.
export class LocalHistory {
  private db?: Database.Database;
  private timer?: ReturnType<typeof setInterval>;
  private disabled = false;
  private days: HistoryResult['days'] = 0;
  private epoch = 0;
  private open(create = false) {
    if (this.db) return this.db;
    const file = path.join(getManagerStorageDir(), 'quota-history.db');
    if (!fs.existsSync(file)) {
      if (!create) return;
      fs.closeSync(fs.openSync(file, 'wx', 0o600));
    }
    if (!fs.lstatSync(file).isFile()) throw Error('history');
    const db = new Database(file, { timeout: 200 });
    try {
      db.exec(`PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS policy(days INTEGER NOT NULL, epoch INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS samples(
         account TEXT NOT NULL, minutes INTEGER NOT NULL, at INTEGER NOT NULL,
         remaining REAL NOT NULL, reset INTEGER NOT NULL, scope TEXT NOT NULL,
         drop_value REAL NOT NULL, renewal INTEGER NOT NULL, epoch INTEGER NOT NULL,
         PRIMARY KEY(account,minutes,at)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS history_time ON samples(at);`);
      const policy = db.prepare('SELECT * FROM policy').get() as
        { days: number; epoch: number } | undefined;
      this.days = historyDays.parse(policy?.days ?? 0);
      this.epoch = policy?.epoch ?? 0;
      this.db = db;
      this.clean();
      return db;
    } catch (e) {
      db.close();
      this.db = undefined;
      throw e;
    }
  }
  private clean() {
    this.db?.prepare('DELETE FROM samples WHERE at < ?').run(Date.now() - (this.days || 7) * day);
  }
  start() {
    if (this.timer) return;
    try {
      this.open();
    } catch {
      this.disabled = true;
    }
    this.timer = setInterval(() => {
      try {
        this.clean();
      } catch {
        this.disabled = true;
      }
    }, 3600000);
    this.timer.unref();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.db?.close();
    this.db = undefined;
    this.days = 0;
  }
  forget(id: string) {
    try {
      this.db?.prepare('DELETE FROM samples WHERE account=?').run(hash(id));
    } catch {
      this.disabled = true;
    }
  }
  record(id: string, source: QuotaSource | null) {
    const db = this.db;
    if (!db || this.disabled || !this.days || !source?.quota || !source.lastUpdatedAt) return;
    try {
      const account = hash(id);
      const now = Date.now();
      const scope = hash(JSON.stringify([source.quota.limitId, source.quota.planType]));
      const readings = readCodexQuota(source, now).windows;
      for (const w of readings) {
        const { minutes, resetsAt: reset, remaining: left } = w;
        if (
          !minutes ||
          w.kind === 'generic' ||
          !reset ||
          left === null ||
          readings.filter((v) => v.minutes === minutes).length !== 1
        )
          continue;
        const at =
          [source.quota.primary, source.quota.secondary].find(
            (v) => v?.windowDurationMins === minutes,
          )?.measuredAt ?? source.lastUpdatedAt;
        if (!Number.isSafeInteger(at) || at > now || at < this.epoch) continue;
        const last = db
          .prepare(
            'SELECT at,remaining AS "left",reset,scope,epoch FROM samples WHERE account=? AND minutes=? ORDER BY at DESC LIMIT 1',
          )
          .get(account, minutes) as Sample | undefined;
        if (last && at <= last.at) continue;
        const related =
          last &&
          last.scope === scope &&
          last.epoch === this.epoch &&
          last.at >= now - this.days * day;
        const drop = related && last.reset === reset ? Math.max(0, last.left - left) : 0;
        const renewed = related && reset > last.reset && (at >= last.reset || left > last.left);
        if (related && reset === last.reset && left === last.left && at - last.at < 300000)
          continue;
        db.prepare('INSERT INTO samples VALUES (?,?,?,?,?,?,?,?,?)').run(
          account,
          minutes,
          at,
          left,
          reset,
          scope,
          drop,
          renewed ? 1 : 0,
          this.epoch,
        );
      }
    } catch {
      this.disabled = true;
    }
  }
  control(action: HistoryAction): HistoryResult {
    const db = this.open(action.type === 'set' && !!action.days);
    if (!db) return { days: 0, rows: [] };
    if (action.type === 'set' || action.type === 'clear') {
      const days = action.type === 'set' ? action.days : this.days;
      const epoch = action.type === 'clear' || !this.days || !days ? Date.now() : this.epoch;
      db.transaction(() => {
        db.prepare('DELETE FROM policy').run();
        db.prepare('INSERT INTO policy VALUES(?,?)').run(days, epoch);
        if (action.type === 'clear' || !days) db.prepare('DELETE FROM samples').run();
        else db.prepare('DELETE FROM samples WHERE at < ?').run(Date.now() - days * day);
      })();
      this.days = days;
      this.epoch = epoch;
      this.disabled = false;
    }
    if (this.disabled) throw Error('history');
    const result: HistoryResult = { days: this.days, rows: [] };
    if (action.type === 'read' && action.id && this.days) {
      const now = Date.now();
      for (const minutes of [300, 10080]) {
        const samples = db
          .prepare(
            'SELECT at,remaining AS "left",reset,scope,drop_value AS "drop",renewal,epoch FROM samples WHERE account=? AND minutes=? AND at>? AND at<=? ORDER BY at',
          )
          .all(hash(action.id), minutes, now - 7 * day, now) as Sample[];
        // Group at local calendar boundaries, including days with a daylight-saving change.
        const daily = db
          .prepare(
            `
          WITH hours AS (
            SELECT date(at/1000,'unixepoch','localtime') AS date,
                   CAST(strftime('%H',at/1000,'unixepoch','localtime') AS INTEGER) AS hour,
                   sum(drop_value) AS used,sum(renewal) AS resets
            FROM samples WHERE account=? AND minutes=? AND at>=? AND at<=? GROUP BY date,hour
          ), ranked AS (
            SELECT *,row_number() OVER (PARTITION BY date ORDER BY used DESC,hour) AS rank FROM hours
          )
          SELECT date,round(sum(used),1) AS "drop",sum(resets) AS renewals,
            max(CASE WHEN rank=1 AND used>0 THEN hour END) AS peak FROM ranked GROUP BY date ORDER BY date DESC
        `,
          )
          .all(
            hash(action.id),
            minutes,
            now - this.days * day,
            now,
          ) as HistoryResult['rows'][number]['daily'];
        if (daily.length) result.rows.push({ ...summarizeHistory(minutes, samples, now), daily });
      }
    }
    return result;
  }
}
export const historyStore = new LocalHistory();
