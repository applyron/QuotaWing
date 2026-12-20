// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUPPORTED_APP_LANGUAGES } from '@/utils/language';

const windowStorageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
const globalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

function restoreStorage(): void {
  if (windowStorageDescriptor) {
    Object.defineProperty(window, 'localStorage', windowStorageDescriptor);
  }
  if (globalStorageDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', globalStorageDescriptor);
  }
}

afterEach(() => {
  restoreStorage();
  vi.resetModules();
});

describe('i18n storage fallback', () => {
  it('localStorage okunamadığında varsayılan dille başlatılır', async () => {
    const inaccessibleStorage = {
      clear: vi.fn(),
      getItem: vi.fn(() => {
        throw new DOMException('Storage is unavailable', 'SecurityError');
      }),
      key: vi.fn(() => null),
      length: 0,
      removeItem: vi.fn(),
      setItem: vi.fn(),
    } satisfies Storage;
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: inaccessibleStorage,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: inaccessibleStorage,
    });
    vi.resetModules();

    const { default: i18n } = await import('../../localization/i18n');

    expect(SUPPORTED_APP_LANGUAGES).toContain(i18n.language);
  });
});
