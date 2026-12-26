import { z } from 'zod';
import { getCodexRecordIdentityKey } from './codexIdentity';
import type { CodexAccountRecord } from './types';

export const accountColors = ['green', 'blue', 'violet', 'amber', 'rose'] as const;
export const accountSorts = [
  'recommended',
  'custom',
  'fiveHour',
  'weekly',
  'updated',
  'name',
] as const;
const entrySchema = z.strictObject({
  favorite: z.boolean(),
  archived: z.boolean(),
  excludeFromRotation: z.boolean().default(false),
  group: z.string().max(40),
  tag: z.string().max(24),
  color: z.enum(accountColors),
  note: z.string().max(1000),
});
export type AccountPreference = z.infer<typeof entrySchema>;
export const emptyPreference: AccountPreference = {
  favorite: false,
  archived: false,
  excludeFromRotation: false,
  group: '',
  tag: '',
  color: 'green',
  note: '',
};
const threshold = z.int().min(0).max(100);
export const preferenceSchema = z.strictObject({
  entries: z.record(z.string(), entrySchema),
  order: z.array(z.string()),
  sort: z.enum(accountSorts),
  notifications: z.strictObject({
    quiet: z.boolean(),
    low: z.boolean(),
    renewed: z.boolean(),
    login: z.boolean(),
    short: threshold,
    weekly: threshold,
  }),
});
export type Preferences = z.infer<typeof preferenceSchema>;
export const defaultPreferences: Preferences = {
  entries: {},
  order: [],
  sort: 'recommended',
  notifications: { quiet: false, low: true, renewed: true, login: true, short: 10, weekly: 10 },
};

// Signing in again may replace the identity while retaining the database row.
export function preferenceKey(account: Pick<CodexAccountRecord, 'id' | 'accountId' | 'workspace'>) {
  return JSON.stringify([account.id, getCodexRecordIdentityKey(account)]);
}
export function preferenceFor(prefs: Preferences, account: CodexAccountRecord) {
  return prefs.entries[preferenceKey(account)] ?? emptyPreference;
}
export function rotationExclusions(prefs: Preferences) {
  return Object.keys(prefs.entries).filter((key) => {
    const entry = prefs.entries[key];
    return entry.archived || entry.excludeFromRotation;
  });
}

export function accountLists(accounts: CodexAccountRecord[], prefs: Preferences) {
  const archived: CodexAccountRecord[] = [];
  const visible = accounts.filter((account) => {
    if (account.isActive || !preferenceFor(prefs, account).archived) return true;
    archived.push(account);
    return false;
  });
  return { visible, archived };
}

export function inCustomOrder(accounts: CodexAccountRecord[], prefs: Preferences) {
  const positions = new Map(prefs.order.map((key, index) => [key, index]));
  return [...accounts].sort(
    (a, b) =>
      (positions.get(preferenceKey(a)) ?? positions.size) -
        (positions.get(preferenceKey(b)) ?? positions.size) ||
      a.sortOrder - b.sortOrder ||
      a.id.localeCompare(b.id),
  );
}

export function moveAccount(
  prefs: Preferences,
  accounts: CodexAccountRecord[],
  account: CodexAccountRecord,
  neighbor: CodexAccountRecord,
) {
  const order = inCustomOrder(accounts, prefs).map(preferenceKey);
  const index = order.indexOf(preferenceKey(account));
  const other = order.indexOf(preferenceKey(neighbor));
  if (index < 0 || !order[other]) return prefs;
  [order[index], order[other]] = [order[other], order[index]];
  return { ...prefs, sort: 'custom' as const, order };
}
