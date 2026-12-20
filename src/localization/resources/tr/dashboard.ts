export const trDashboard = {
  dashboard: {
    remaining: 'kalan',
    schedule: {
      title: 'Yaklaşan yenilenmeler',
      all: 'Tümü',
      empty: 'Yaklaşan yenilenme yok',
      weekly: 'Haftalık',
      short: '5 saat',
    },
    tasks: {
      progress: '{{done}}/{{total}} adım',
      title: 'Görevler',
      question: 'Yanıt bekliyor',
      approval: 'Onay bekliyor',
      both: 'Yanıt ve onay bekliyor',
      running: 'Çalışıyor',
      paused: 'Duraklatıldı',
      failed: 'Hata',
      complete: 'Tamamlandı',
      idle: 'Boşta',
      empty: 'Açık görev yok',
      waiting: '{{count}} karar bekliyor',
      setup: 'Bağlantı ayarları',
    },
    title: 'Kontrol Paneli',
    activeAccounts: {
      kicker: 'Etkin hesap',
      lastRefreshed: 'Son güncelleme · {{date}}',
      stale: 'Veri güncel değil · {{date}}',
    },
    states: {
      queryFailed: { title: 'Codex hesapları alınamadı' },
      noActive: {
        title: 'Etkin hesap seçilmemiş',
        description:
          'Kayıtlı hesaplarınız hazır. Çalışmaya başlamadan önce etkin Codex hesabını seçin.',
        action: 'Hesap Seç',
      },
      firstUse: {
        title: 'İlk Codex hesabınızı bağlayın',
        description:
          'Kota izlemeyi ve güvenli hesap geçişini başlatmak için hesap ekleyin veya güncel Codex oturumunu içe aktarın.',
        action: 'Hesapları Aç',
      },
    },
    health: {
      kicker: 'Sistem Sağlığı',
      unavailable: 'Servis durumu alınamadı. Ayrıntıları açıp yeniden deneyin.',
      lastUpdated: 'Güncellendi',
      states: {
        idle: 'Boşta',
        starting: 'Başlatılıyor',
        ready: 'Hazır',
        degraded: 'Kısıtlı',
        unsupported: 'Desteklenmiyor',
        error: 'Hata',
      },
      services: {
        config: 'Yapılandırma',
        security: 'Kimlik Bilgisi Deposu',
        codex_monitor: 'Codex İzleyici',
        orpc_transport: 'ORPC Aktarımı',
      },
      messages: {
        config: {
          idle: 'Yapılandırma henüz denetlenmedi.',
          starting: 'Yapılandırma hazırlanıyor.',
          ready: 'Yapılandırma kullanıma hazır.',
          degraded: 'Yapılandırmanın bazı bölümleri kullanılamıyor.',
          unsupported: 'Yapılandırma bu sistemde desteklenmiyor.',
          error: 'Yapılandırma yüklenemedi.',
        },
        security: {
          idle: 'Kimlik bilgisi deposu henüz denetlenmedi.',
          starting: 'Güvenli kimlik bilgisi deposu denetleniyor.',
          ready: 'Kimlik bilgileri işletim sistemi kasasıyla korunuyor.',
          degraded: 'Kimlik bilgisi deposu sınırlı çalışıyor.',
          unsupported: 'Bu sistemde güvenli kimlik bilgisi deposu bulunamadı.',
          error: 'Kimlik bilgisi deposuna erişilemiyor.',
        },
        codex_monitor: {
          idle: 'Codex izleyici henüz çalıştırılmadı.',
          starting: 'Codex izleyici ilk denetimini yapıyor.',
          ready: 'Codex hesapları arka planda izleniyor.',
          degraded: 'Codex hesapları sınırlı olarak izlenebiliyor.',
          unsupported: 'Codex CLI bu cihazda kullanılamıyor.',
          error: 'Codex hesapları yenilenemedi.',
        },
        orpc_transport: {
          idle: 'Uygulama içi iletişim henüz kurulmadı.',
          starting: 'Uygulama içi iletişim kuruluyor.',
          ready: 'Uygulama içi iletişim hazır.',
          degraded: 'Uygulama içi iletişim sınırlı çalışıyor.',
          unsupported: 'Uygulama içi iletişim bu sistemde desteklenmiyor.',
          error: 'Uygulama içi iletişim kurulamadı.',
        },
      },
    },
    operationalAlerts: {
      kicker: 'Dikkat gerektirenler',
      emptyTitle: 'Bekleyen uyarı yok',
      emptyDescription: 'Şu anda işlem yapmanız gerekmiyor.',
      startingTitle: 'Durum kontrol ediliyor',
      startingDescription: 'Hesaplar ve servisler denetleniyor.',
      items: {
        service: {
          title: 'Servisleri kontrol edin',
          description: 'Etkilenen servisleri ve sorunları sistem ayrıntılarında inceleyin.',
        },
        session: {
          title: 'Oturum doğrulanamadı',
          description: 'Hesaplar ekranında Codex oturumunu kontrol edin.',
        },
        fiveHourRisk: '5 saatlik kota %5 veya altında',
        weeklyRisk: 'Haftalık kota %5 veya altında',
        quotaRiskHint: '{{identity}} için yenilenme zamanını kontrol edin.',
        quotaUnknown: {
          title: 'Etkin hesabın kotası güncel değil',
          description: 'Hesaplar ekranından kotayı yenileyin.',
        },
        codexRequiresLogin: {
          title: 'Yeniden giriş gerekli',
          description: '{{identity}} için yeniden giriş yapın.',
        },
        quotaExhausted: {
          title: 'Kota tükendi',
          description: '{{identity}} için yenilenme zamanını kontrol edin.',
        },
        quotaLimited: {
          title: 'Kota azalıyor',
          description: '{{identity}} için kalan kota %10 veya altında.',
        },
        pendingActivation: {
          title: 'Hesap geçişi bekliyor',
          description: 'Etkinleştirme, çalışan Codex işlemi tamamlandığında uygulanacak.',
        },
      },
    },
  },
} as const;
