// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CodexAccountRecord } from '../../codex/types';
import {
  availableTarget,
  DesktopSnapshotSchema,
  PickerActionSchema,
} from '../../codex/desktopSwitch';
import { buildDesktopSnapshot } from '../../codex/desktopSnapshot';
import { destroyTray, initTray, trayItems, updateTrayMenu } from '../../ipc/tray/handler';
import { trayQuota, fillWing } from '../../ipc/tray/quotaIcon';
import { useQuotaClock } from '../../hooks/useQuotaClock';

const publish = vi.hoisted(() => vi.fn());
const updateIcon = vi.hoisted(() => vi.fn());
const tooltip = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({
  nativeImage: {
    createFromPath: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 1, height: 1 }),
      toBitmap: () => Buffer.from([155, 137, 133, 255]),
    }),
    createFromBitmap: (pixels: Buffer) => pixels,
  },
  Menu: { buildFromTemplate: (template: unknown) => template },
  Tray: class {
    setContextMenu = publish;
    setToolTip = tooltip;
    setImage = updateIcon;
    on = vi.fn();
    destroy = vi.fn();
  },
}));
vi.mock('../../utils/logger', () => ({ logger: { error: vi.fn() } }));
afterEach(() => {
  destroyTray();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function account(now: number, active = false) {
  return {
    id: active ? 'current' : 'other',
    isActive: active,
    label: active ? 'A & B' : 'Spare',
    email: null,
    accountId: 'private-identity',
    snapshot: {
      session: { state: 'ready' },
      lastUpdatedAt: now,
      quota: {
        primary: { usedPercent: 65, windowDurationMins: 10080, resetsAt: now + 700_000 },
        secondary: {
          usedPercent: active ? 100 : 32,
          windowDurationMins: 300,
          resetsAt: now + 2000,
        },
      },
    },
  } as CodexAccountRecord;
}
function snapshot(accounts: CodexAccountRecord[], now: number) {
  return buildDesktopSnapshot({
    accounts,
    now,
    language: 'tr',
    dark: false,
    live: true,
    state: 'ready',
    refreshAllowed: true,
  });
}
const actions = { pick: vi.fn(), refresh: vi.fn(), accounts: vi.fn() };
function items(data: ReturnType<typeof snapshot>) {
  return trayItems(
    { snapshot: data, shortcut: true, working: false, refreshFailed: false },
    actions,
    'tr',
  );
}

it('shares the weekly-only recommendation and its localized reason with the tray and quick picker', () => {
  const now = Date.now();
  const weekly = account(now);
  const quota = weekly.snapshot!.quota!;
  quota.secondary = null;
  quota.weeklyOnly = true;
  const data = DesktopSnapshotSchema.parse(snapshot([account(now, true), weekly], now));
  expect(data.recommended).toBe(weekly.id);
  expect(data.recommendationReason).toBe('Listedeki tek uygun hesap.');
  expect(items(data).find((item) => item.id === 'recommended')?.label).toContain(
    data.recommendationReason,
  );
  expect(availableTarget(data, weekly.id)).toBe(true);
});
it('expires each tray reading and the recommendation locally at its own deadline', () => {
  vi.useFakeTimers();
  const now = Date.now();
  const accounts = [account(now, true), account(now)];
  const hook = renderHook(() =>
    snapshot(accounts, useQuotaClock(accounts.map((row) => row.snapshot))),
  );
  const labels = () => items(hook.result.current).map((item) => item.label);
  expect(labels()).toEqual(
    expect.arrayContaining([
      expect.stringContaining('A && B'),
      expect.stringContaining('5 saat · Tükendi'),
      expect.stringContaining('Haftalık · %35'),
    ]),
  );
  expect(hook.result.current.recommended).toBe('other');
  act(() => vi.advanceTimersByTime(2000));
  expect(labels()).toEqual(
    expect.arrayContaining([
      expect.stringContaining('5 saat · Güncel değil'),
      expect.stringContaining('Haftalık · %35'),
    ]),
  );
  expect(hook.result.current.recommended).toBeNull();
  expect(availableTarget(hook.result.current, 'other')).toBe(false);
  act(() => vi.advanceTimersByTime(600000));
  expect(labels()).toContainEqual(expect.stringContaining('Haftalık · Güncel değil'));
  hook.unmount();
});

it('sends only the display projection, reviews the recommended account and blocks stale or unknown targets', () => {
  const now = Date.now();
  const data = snapshot([account(now, true), account(now)], now);
  expect(DesktopSnapshotSchema.parse(data)).toEqual(data);
  expect(JSON.stringify(data)).not.toContain('private-identity');
  expect(DesktopSnapshotSchema.safeParse({ ...data, tokens: {} }).success).toBe(false);
  expect(PickerActionSchema.safeParse({ kind: 'activate', id: 'other', force: true }).success).toBe(
    false,
  );
  expect(availableTarget(data, 'current')).toBe(false);
  expect(availableTarget(data, 'missing')).toBe(false);
  const template = items(data);
  const click = (id: string) => {
    const item = template.find((option) => option.id === id)!;
    (item.click as () => void)();
  };
  click('recommended');
  expect(actions.pick).toHaveBeenCalledWith('other');
  expect(actions.refresh).not.toHaveBeenCalled();
  click('refresh');
  expect(actions.refresh).toHaveBeenCalledOnce();
  for (const state of ['busy', 'pending', 'recovery', 'blocked'] as const) {
    const locked = { ...data, state };
    expect(availableTarget(locked, 'other')).toBe(false);
    expect(items(locked).find((item) => item.id === 'recommended')?.enabled).toBe(false);
  }
});

it.runIf(process.platform === 'linux')(
  'coalesces native menu changes, keeps target IDs fresh and cancels pending work on exit',
  () => {
    vi.useFakeTimers();
    vi.stubEnv('NODE_ENV', 'development');
    const now = Date.now();
    const state = {
      snapshot: snapshot([account(now, true), account(now)], now),
      shortcut: false,
      working: false,
      refreshFailed: false,
    };
    initTray({} as Electron.BrowserWindow, () => state, actions);
    expect(publish).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 100; i++) {
      state.working = i % 2 === 1;
      updateTrayMenu();
    }
    vi.advanceTimersByTime(200);
    expect(publish).toHaveBeenCalledTimes(2);
    updateTrayMenu();
    vi.advanceTimersByTime(200);
    expect(publish).toHaveBeenCalledTimes(2);
    state.snapshot.rows[0].id = 'replacement';
    state.snapshot.recommended = 'replacement';
    updateTrayMenu();
    vi.advanceTimersByTime(200);
    expect(publish).toHaveBeenCalledTimes(3);
    state.working = false;
    updateTrayMenu();
    destroyTray();
    vi.advanceTimersByTime(500);
    expect(publish).toHaveBeenCalledTimes(3);
  },
);

it('chooses the five-hour balance, including zero and stale windows, before weekly usage', () => {
  const now = Date.now();
  const active = account(now, true);
  expect(trayQuota(null)).toBeNull();
  expect(trayQuota(snapshot([account(now)], now))).toBeNull();
  expect(trayQuota(snapshot([active], now))?.remaining).toBe(0);
  expect(trayQuota(snapshot([active], now + 2000))?.remaining).toBeNull();
  active.snapshot!.quota!.secondary = null;
  expect(trayQuota(snapshot([active], now))?.remaining).toBe(35);
  active.snapshot!.quota!.primary!.windowDurationMins = 60;
  expect(trayQuota(snapshot([active], now))).toBeNull();
});

it('fills the visible wing from the bottom and preserves transparent and antialiased edges', () => {
  const pixels = Buffer.from([0, 0, 0, 0, 155, 137, 133, 255, 77, 68, 66, 127, 78, 69, 67, 128]);
  const empty = fillWing(pixels, 2, 0);
  const half = fillWing(pixels, 2, 50);
  const full = fillWing(pixels, 2, 100);
  expect(pixels).toEqual(empty);
  expect(half.subarray(0, 8)).toEqual(empty.subarray(0, 8));
  expect(half.subarray(8)).toEqual(full.subarray(8));
  expect([...full]).toEqual([0, 0, 0, 0, 31, 100, 255, 255, 15, 50, 127, 127, 16, 50, 128, 128]);
});

it('updates a native image only on balance changes and restores gray on expiry', () => {
  vi.useFakeTimers();
  vi.stubEnv('NODE_ENV', 'development');
  const now = Date.now();
  const active = account(now, true);
  active.snapshot!.quota!.secondary!.usedPercent = 0;
  const state = {
    snapshot: snapshot([active], now),
    shortcut: true,
    working: false,
    refreshFailed: false,
  };
  initTray({} as Electron.BrowserWindow, () => state, actions);
  expect(updateIcon.mock.calls[0][0]).toEqual(Buffer.from([31, 100, 255, 255]));
  expect(tooltip).toHaveBeenLastCalledWith('QuotaWing · 5 saat · %100');
  updateTrayMenu();
  vi.advanceTimersByTime(200);
  expect(updateIcon).toHaveBeenCalledTimes(1);
  active.snapshot!.quota!.secondary!.usedPercent = 50;
  state.snapshot = snapshot([active], now);
  updateTrayMenu();
  vi.advanceTimersByTime(200);
  expect(updateIcon).toHaveBeenCalledTimes(2);
  state.snapshot = snapshot([active], now + 2000);
  updateTrayMenu();
  vi.advanceTimersByTime(200);
  expect(updateIcon).toHaveBeenCalledTimes(3);
  expect(tooltip).toHaveBeenLastCalledWith('QuotaWing · 5 saat · Güncel değil');
});
