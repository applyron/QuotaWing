// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_STORAGE_KEYS } from '@/constants';
import { SUPPORTED_APP_LANGUAGES } from '@/utils/language';

const cookieDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');

function installCookieProbe(): { reads: () => number; restore: () => void } {
  let reads = 0;
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get() {
      reads += 1;
      return '';
    },
    set() {},
  });

  return {
    reads: () => reads,
    restore: () => {
      Reflect.deleteProperty(document as unknown as Record<string, unknown>, 'cookie');
      if (cookieDescriptor) {
        Object.defineProperty(Document.prototype, 'cookie', cookieDescriptor);
      }
    },
  };
}

afterEach(() => {
  localStorage.clear();
  vi.resetModules();
});

describe('renderer dil modülü başlangıç sözleşmesi', () => {
  it('modül değerlendirmesi sırasında çerez kavanozuna hiç dokunmaz', async () => {
    // Sözleşme: paketlenmiş renderer `file://` kökeninde çalışır ve hiç çerez
    // kullanmaz. `document.cookie`, tarayıcı sürecine senkron ve bloke eden bir
    // tur attığı için modül değerlendirmesi sırasında okunmamalıdır; bloke olan
    // bir çağrı ne try/catch ile yakalanabilir ne de zaman aşımına uğrar.
    const probe = installCookieProbe();

    try {
      await import('@/localization/i18n');
      expect(probe.reads()).toBe(0);
    } finally {
      probe.restore();
    }
  });

  it('saklanan dili başlangıç dili olarak uygular', async () => {
    localStorage.setItem(LOCAL_STORAGE_KEYS.LANGUAGE, 'en');

    const { default: i18n } = await import('@/localization/i18n');

    expect(i18n.language).toBe('en');
  });

  it('saklanan dil yoksa desteklenen varsayılan dille başlar', async () => {
    const { default: i18n } = await import('@/localization/i18n');

    expect(SUPPORTED_APP_LANGUAGES).toContain(i18n.language);
    expect(i18n.t('app.loading')).not.toBe('app.loading');
  });
});
