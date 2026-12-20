export const trCommon = {
  appName: 'QuotaWing',
  app: {
    loading: 'Uygulama yükleniyor',
    alreadyRunning: {
      title: 'QuotaWing zaten çalışıyor',
      description: 'İkinci bir örnek açılmadı; mevcut pencere öne getirildi.',
    },
    networkHint: {
      title: 'Ağ bağlantısı algılanmıyor',
      description:
        'Ağ gerektiren Codex işlemleri başarısız olabilir. Yerel veriler ve ayarlar kullanılabilir.',
    },
  },
  statusBar: {
    checking: 'Kontrol ediliyor',
    noSession: 'Oturum yok',
    codexRefreshLabel: 'Codex durumunu yenile',
    refreshFailedTitle: 'Codex yenilenemedi',
    refreshFailedDescription: 'Codex durumu yenilenemedi.',
  },
  action: {
    retry: 'Yeniden dene',
    cancel: 'İptal',
    openDiagnostics: 'Tanılama raporunu aç',
    close: 'Kapat',
  },
  a11y: {
    close: 'Kapat',
    selectAccount: '{{target}} hesabını seç',
  },
  error: {
    generic: 'Beklenmeyen bir hata oluştu.',
    offline: 'Şu anda çevrimdışısınız. Bu ağ işlemi için yeniden bağlanın.',
    keychainUnavailable: 'Kimlik bilgisi deposu kullanılamıyor.',
    credentialKeyConflict:
      'Kayıtlı anahtar şifreli hesap verileriyle uyuşmuyor. Veriyi korumak için işlem durduruldu.',
    credentialDecryptFailed: 'Saklanan kimlik bilgileri çözülemedi.',
    credentialDecryptHint: {
      relogin: 'Codex hesabınızda yeniden oturum açın.',
      clearData: 'Sorun sürerse etkilenen Codex hesabını kaldırıp yeniden ekleyin.',
    },
  },
  nav: {
    primary: 'Ana navigasyon',
    dashboard: 'Kontrol Paneli',
    accounts: 'Hesaplar',
    settings: 'Ayarlar',
  },
  accounts: {
    title: 'Codex Hesapları',
    loading: 'Codex hesapları yükleniyor',
  },
  commandPalette: {
    title: 'Komut Paleti',
    shortLabel: 'Hızlı Komutlar',
    description: 'Sayfalara gidin ve güvenli Codex hesap işlemlerini çalıştırın.',
    placeholder: 'Sayfa, eylem veya hesap ara...',
    searchLabel: 'Komut ara',
    empty: 'Eşleşen komut bulunamadı.',
    hint: 'Ok tuşlarıyla gezin, Enter ile çalıştırın.',
    groups: { navigation: 'Navigasyon', actions: 'Hesap işlemi', accounts: 'Hazır hesap' },
    commands: {
      dashboard: 'Kontrol Paneline Git',
      accounts: 'Hesaplara Git',
      settings: 'Ayarlara Git',
      refreshAll: 'Tüm Hesapları Yenile',
      addAccount: 'Codex Hesabı Ekle',
      activateAccount: '{{identity}} hesabını etkinleştir',
    },
  },
} as const;
