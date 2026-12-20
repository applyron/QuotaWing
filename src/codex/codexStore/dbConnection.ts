import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';

interface CodexDbConnection {
  raw: Database.Database;
  orm: BetterSQLite3Database<typeof schema>;
}

export function configureCodexDatabase(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
}

export function openCodexDrizzleConnection(dbPath: string): CodexDbConnection {
  const raw = new Database(dbPath);
  configureCodexDatabase(raw);
  return {
    raw,
    orm: drizzle(raw, { schema }),
  };
}
