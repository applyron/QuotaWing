import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import {
  DEFAULT_APP_LANGUAGE,
  FALLBACK_APP_LANGUAGE,
  SUPPORTED_APP_LANGUAGES,
  normalizeAppLanguage,
} from '@/utils/language';
import { enTranslation } from './resources/en';
import { trTranslation } from './resources/tr';

// Başlangıç dili doğrudan bu depodan okunur. Tarayıcı dil dedektörü eklentisi
// bilinçli olarak kullanılmaz: `lng` her zaman açıkça verildiği için i18next
// dedektörün `detect()` çağrısını hiç çalıştırmaz, dil kalıcılığı ise
// `setAppLanguage` tarafından aynı anahtara zaten yazılır. Eklenti buna karşılık
// import anında modül kapsamında `document.cookie` okur; `file://` kökenli
// paketlenmiş renderer'da bu senkron çerez turu geri dönmeyebilir ve renderer
// ana iş parçacığı modül değerlendirmesi içinde kalıcı olarak bloke olur.
const LANGUAGE_STORAGE_KEY = 'lang';

function readInitialLanguage() {
  if (typeof window === 'undefined') {
    return DEFAULT_APP_LANGUAGE;
  }

  try {
    return normalizeAppLanguage(
      window.localStorage.getItem(LANGUAGE_STORAGE_KEY),
      DEFAULT_APP_LANGUAGE,
    );
  } catch {
    return DEFAULT_APP_LANGUAGE;
  }
}

const initialLanguage = readInitialLanguage();

i18n.use(initReactI18next).init({
  lng: initialLanguage,
  fallbackLng: FALLBACK_APP_LANGUAGE,
  supportedLngs: [...SUPPORTED_APP_LANGUAGES],
  load: 'currentOnly',
  interpolation: { escapeValue: false },
  resources: {
    en: {
      translation: enTranslation,
    },
    tr: {
      translation: trTranslation,
    },
  },
});

export default i18n;
