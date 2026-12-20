// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { APP_SHORTCUT_EVENTS, bindAppShortcuts } from '@/utils/appShortcuts';

describe('app shortcuts', () => {
  it('üç ana rota için sıralı navigasyon kısayollarını kullanır', () => {
    const navigate = vi.fn();
    const cleanup = bindAppShortcuts(window, {
      getPathname: () => '/',
      navigate,
      reload: vi.fn(),
      refreshCodexAccounts: vi.fn(),
      openCommandPalette: vi.fn(),
    });

    for (const key of ['1', '2', '3']) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true }));
    }

    expect(navigate.mock.calls).toEqual([[`/`], ['/accounts'], ['/settings']]);
    cleanup();
  });

  it('refreshes only Codex accounts and only on the accounts route', () => {
    const refreshCodexAccounts = vi.fn();
    const cleanup = bindAppShortcuts(window, {
      getPathname: () => '/accounts',
      navigate: vi.fn(),
      reload: vi.fn(),
      refreshCodexAccounts,
      openCommandPalette: vi.fn(),
    });

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true }));
    expect(refreshCodexAccounts).toHaveBeenCalledOnce();
    cleanup();
  });

  it('exposes only Codex account shortcut events', () => {
    expect(APP_SHORTCUT_EVENTS).toEqual({
      refreshCodexAccounts: 'quotawing:shortcut:refresh-codex-accounts',
      openCodexLogin: 'quotawing:codex:open-login',
      openCommandPalette: 'quotawing:shortcut:open-command-palette',
    });
  });

  it('opens the command palette from an input and blocks it behind an open product dialog', () => {
    const openCommandPalette = vi.fn();
    const input = document.createElement('input');
    document.body.append(input);
    const cleanup = bindAppShortcuts(window, {
      getPathname: () => '/',
      navigate: vi.fn(),
      reload: vi.fn(),
      refreshCodexAccounts: vi.fn(),
      openCommandPalette,
      hasOpenProductDialog: () => false,
    });

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    expect(openCommandPalette).toHaveBeenCalledOnce();
    cleanup();
    input.remove();

    const blocked = bindAppShortcuts(window, {
      getPathname: () => '/',
      navigate: vi.fn(),
      reload: vi.fn(),
      refreshCodexAccounts: vi.fn(),
      openCommandPalette,
      hasOpenProductDialog: () => true,
    });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
    expect(openCommandPalette).toHaveBeenCalledOnce();
    blocked();
  });
});
