import { z } from 'zod';

export const QUICK_SHORTCUT = 'Ctrl+Shift+Space';
export const DESKTOP_IPC = {
  hidden: 'desktop-switch:hidden',
  privacy: 'desktop-switch:privacy',
  notify: 'desktop-switch:notify',
  snapshot: 'desktop-switch:snapshot',
  command: 'desktop-switch:command',
  result: 'desktop-switch:result',
  shortcut: 'desktop-switch:shortcut',
  picker: 'desktop-switch:picker',
  action: 'desktop-switch:action',
} as const;

const text = z.string().max(512);
const row = z.strictObject({
  id: text.min(1),
  name: text,
  detail: text,
  quota: z
    .array(
      z.strictObject({
        summary: text,
        reset: text.nullable(),
        remaining: z.number().min(0).max(100).nullable(),
        kind: z.enum(['fiveHours', 'weekly', 'generic']),
      }),
    )
    .max(2),
  health: z.enum(['ready', 'limited', 'exhausted', 'login', 'unknown']),
});
export const DesktopSnapshotSchema = z.strictObject({
  active: row.nullable(),
  details: z.array(text).max(3),
  rows: z.array(row),
  hasAccounts: z.boolean(),
  recommended: text.nullable(),
  recommendationReason: text.optional(),
  live: z.boolean(),
  state: z.enum(['ready', 'busy', 'recovery', 'blocked', 'pending']),
  refreshAllowed: z.boolean(),
  language: z.enum(['tr', 'en']),
  dark: z.boolean(),
});
export type DesktopSnapshot = z.infer<typeof DesktopSnapshotSchema>;
export type DesktopRow = z.infer<typeof row>;
export type DesktopCommand =
  { kind: 'activate'; id: string } | { kind: 'refresh' } | { kind: 'accounts' };
export const PickerActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('activate'), id: text.min(1) }),
  z.strictObject({ kind: z.literal('cancel') }),
  z.strictObject({ kind: z.literal('accounts') }),
  z.strictObject({ kind: z.literal('ready') }),
  z.strictObject({ kind: z.literal('refresh') }),
]);
type PickerAction = z.infer<typeof PickerActionSchema>;
export type PickerView = {
  snapshot: DesktopSnapshot;
  target: string | null;
  working: boolean;
  failed: boolean;
  waiting: number;
  refreshFailed: boolean;
};
export interface QuickSwitchBridge {
  listen: (callback: (view: PickerView) => void) => () => void;
  send: (action: PickerAction) => void;
}

export function availableTarget(snapshot: DesktopSnapshot, id: string) {
  return (
    snapshot.state === 'ready' &&
    snapshot.rows.some((row) => row.id === id && row.health === 'ready')
  );
}

export const PRIVACY_SHORTCUT = 'Ctrl+Shift+F9';
export function maskedSnapshot(input: DesktopSnapshot): DesktopSnapshot {
  const ids = [
    ...input.rows.map((row) => row.id),
    ...(input.active ? [input.active.id] : []),
  ].sort();
  const mask = (row: DesktopRow) => ({
    ...row,
    name:
      (input.language === 'tr' ? 'Hesap ' : 'Account ') +
      String(ids.indexOf(row.id) + 1).padStart(2, '0'),
    detail: '',
  });
  return {
    ...input,
    details: [],
    recommendationReason: undefined,
    active: input.active ? mask(input.active) : null,
    rows: input.rows.map(mask),
  };
}
