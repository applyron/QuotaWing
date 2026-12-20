import { describe, expect, it } from 'vitest';
import i18n from '../../localization/i18n';
import { getTrayTexts } from '../../ipc/tray/i18n';
import { DEFAULT_APP_CONFIG } from '../../types/config';
import { getLocalizedErrorMessage } from '../../utils/errorMessages';

describe('localization configuration', () => {
  it('defaults to Turkish with the Codex-only schema', () => {
    expect(DEFAULT_APP_CONFIG.language).toBe('tr');
    expect(Object.keys(DEFAULT_APP_CONFIG).sort()).toEqual(
      ['language', 'theme', 'auto_startup', 'shared_desktop'].sort(),
    );
  });

  it('exposes Turkish Codex tray and account labels', async () => {
    await i18n.changeLanguage('tr');
    expect(getTrayTexts('tr').refresh_status).toBe('Codex durumunu yenile');
    expect(i18n.t('accounts.title')).toBe('Codex Hesapları');
    expect(i18n.t('codex.addAccount')).toBe('Codex Hesabı Ekle');
  });

  it('delegates visible interpolation escaping to React without rendering HTML entities', async () => {
    await i18n.changeLanguage('en');
    expect(i18n.options.interpolation?.escapeValue).toBe(false);
    expect(i18n.t('codex.actions.more', { identity: 'R&D' })).toBe('More actions for R&D');
  });

  it('localizes current Codex credential decryption failures', async () => {
    await i18n.changeLanguage('tr');
    expect(
      getLocalizedErrorMessage(
        new Error('ERR_CREDENTIAL_DECRYPT_FAILED|HINT_RELOGIN'),
        i18n.t.bind(i18n),
      ),
    ).toBe('Saklanan kimlik bilgileri çözülemedi. Codex hesabınızda yeniden oturum açın.');
  });
});
