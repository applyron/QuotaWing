import { DEFAULT_APP_LANGUAGE, normalizeAppLanguage } from '@/utils/language';

const messages = {
  tr: {
    wait: 'Bekle',
    reload: 'Arayüzü Yenile',
    close: 'Uygulamayı Kapat',
    unresponsive: {
      title: 'Arayüz yanıt vermiyor',
      message: 'QuotaWing arayüzü şu anda yanıt vermiyor.',
      detail: 'İşlemin tamamlanmasını bekleyebilir veya yalnız arayüzü yenileyebilirsiniz.',
    },
    crash: {
      title: 'Arayüz kapandı',
      message: 'QuotaWing arayüz işlemi beklenmedik biçimde kapandı.',
      detail: 'Ana süreçteki hesap durumu korunarak arayüzü yeniden yükleyebilirsiniz.',
    },
    repeatedCrash: {
      title: 'Arayüz yeniden çöktü',
      message: 'Arayüz kısa süre içinde ikinci kez kapandı.',
      detail: 'Yeniden yükleme döngüsünü önlemek için uygulama kapatılacak.',
    },
  },
  en: {
    wait: 'Wait',
    reload: 'Reload Interface',
    close: 'Close Application',
    unresponsive: {
      title: 'Interface is not responding',
      message: 'The QuotaWing interface is currently not responding.',
      detail: 'You can wait for the operation to finish or reload the interface.',
    },
    crash: {
      title: 'Interface closed',
      message: 'The QuotaWing interface process closed unexpectedly.',
      detail:
        'You can reload the interface while preserving the account state in the main process.',
    },
    repeatedCrash: {
      title: 'Interface crashed again',
      message: 'The interface closed a second time within a short period.',
      detail: 'The application will close to prevent a reload loop.',
    },
  },
};

export function getRendererRecoveryMessages(language: string) {
  return messages[normalizeAppLanguage(language, DEFAULT_APP_LANGUAGE)];
}
