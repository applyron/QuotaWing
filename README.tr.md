<p align="center">
  <img src="images/logo.svg" width="80" alt="">
</p>
<h1 align="center">QuotaWing</h1>
<p align="center">
  Kalan Codex kotanızı görün, hesapları karşılaştırın ve sistem tepsisinden hesap değiştirin.
</p>
<p align="center">
  <a href="README.md">English</a> · <strong>Türkçe</strong> &nbsp; | &nbsp;
  <a href="#kurulum">Kurulum</a> · <a href="#gizlilik-ve-kurtarma">Gizlilik ve kurtarma</a> · <a href="CONTRIBUTING.md">Katkı</a>
</p>

![Etkin hesabın beş saatlik ve haftalık kotası, yaklaşan yenilenmeler ve önerilen hesap](docs/screenshots/overview-tr.png)

**QuotaWing**, kendi Codex hesaplarınızı tek bilgisayarda yönetmenizi sağlayan bir masaüstü uygulamasıdır. [**Applyron**](https://applyron.com/urunler/quotawing/) tarafından geliştirilir ve dağıtılır. OpenAI ile bağlantısı veya ortaklığı yoktur.

|                                          Koyu temada hesap karşılaştırma                                          |                                                  Bağlantı ve otomasyon ayarları                                                   |
| :---------------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------------------------: |
| [![Kotalar, filtreler ve yenilenme saatleri](docs/screenshots/accounts-tr.png)](docs/screenshots/accounts-tr.png) | [![Genel ayarlardaki bağlantı ve görev sürdürme seçenekleri](docs/screenshots/settings-tr.png)](docs/screenshots/settings-tr.png) |

_Görüntülerde örnek hesaplar kullanıldı. Tam boyutta incelemek için görsele tıklayın._

## Kurulum

[Releases](https://github.com/applyron/QuotaWing/releases/latest) bölümünden sisteminize uygun paketi ve ilgili SHA256SUMS dosyasını indirin. Kurmadan önce dosyanın özetini kontrol edin. Paketlerde dijital imza yoktur.

**Ayarlar → Gelişmiş → Güncellemeler** varsayılan olarak masaüstü bildirimi gönderir. QuotaWing açılışta ve altı saatte bir GitHub’da kararlı sürüm arar. Hesap ve proje verileri gönderilmez. **Yalnızca elle** seçeneği zamanlanmış denetimleri durdurur. **Otomatik kur** seçildiğinde paket indirilir ve GitHub’ın SHA-256 özetiyle doğrulanır. Otomatik kurulum için QuotaWing’in tepside olması, izlenen görevlerin ve onayların tamamlanması beklenir. Elle başlatılan kurulum görevlerin bitmesini beklemez. Windows’ta kullanıcıya özel kurulum sessiz çalışır. Linux ZIP kurulumu için kullanıcıya ait ayrı bir klasör ve `bsdtar` veya `unzip` gerekir. Önceki kurulum aynı üst klasörde korunur. DEB güncellemesi onay için sistem yükleyicisini açar.

| Sistem      | Paket | Kurulum                                                                                                                                                        |
| ----------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux x64   | DEB   | Debian veya Ubuntu’da yalnızca indirdiğiniz sürümün bulunduğu klasörde `sudo apt install ./QuotaWing_*_linux_x64.deb` komutunu çalıştırın.                     |
| Linux x64   | ZIP   | Arşivi ayrı bir klasöre açın. Tüm dosyaları birlikte tutun ve `./quotawing` komutuyla başlatın. glibc ve Electron bağımlılıkları bulunan bir masaüstü gerekir. |
| Windows x64 | EXE   | Kullanıcı hesabınıza kurun ve Başlat menüsünden açın. Windows desteği deneyseldir. Kurulum Wine’da sınandı. Gerçek Windows cihazında henüz doğrulanmadı.       |

Linux’ta `sha256sum -c SHA256SUMS_linux_x64.txt --ignore-missing` çıktısında indirdiğiniz dosyanın doğrulandığını kontrol edin. Windows’ta `Get-FileHash .\QuotaWing_*_windows_x64_setup.exe` sonucunu Windows özet dosyasıyla karşılaştırın. Aynı yerden indirilen özet yalnızca dosya bütünlüğünü kontrol eder.

1. [Codex CLI](https://developers.openai.com/codex/cli/) kurulumunu yapıp `codex --version` ile kontrol edin. QuotaWing sistemdeki sürümü kullanır. Sistem kasasının kilidini açın. Linux’ta çalışan bir Secret Service sağlayıcısı gerekir.
2. **Hesaplar → Codex Hesabı Ekle** ile oturum açın. Etkinleştirmeden önce hesabı ve çalışma alanını kontrol edin. Geçiş yerel Codex oturumunu değiştirir. Önce açık işlerinizi kaydedin.
3. QuotaWing açıkken uygun hesapların kotası beş dakikada bir yenilenir. Bağlı oturumlardaki değişiklikler daha erken görünebilir. **Son kullanım**, kotada düşüş gözlenen zamandır. Kota veya sıfırlama hakkı görünmüyorsa hizmet kullanılabilir bir değer iletmemiştir.

**Tepsi simgesinin turuncu alanı** kalan beş saatlik kotayı gösterir. Yalnız haftalık sınır varsa bu kota kullanılır. Simge gri olduğunda kota bitmiş veya veri alınamamış olabilir. Ayrıntılar için imleci simgenin üzerine getirin. **Ctrl+Shift+Space** hızlı geçişi, **Ctrl+K** komutları, **Ctrl+Shift+F9** gizlilik modunu açar. Kısayol başka bir uygulama tarafından kullanılıyorsa tepsi menüsünü kullanabilirsiniz.

## Masaüstü bağlantısı ve otomasyon

**Ayarlar → Genel → ChatGPT ve Codex bağlantısı** paketli uygulamada başlangıçta açıktır. Bu özellik deneyseldir. QuotaWing ilk açılışta desteklenen kişisel başlatıcıları yedekleyip düzenleyebilir. Kurulumdan sonra ChatGPT veya Codex’i her zamanki gibi açın. Uygulama zaten açıksa işiniz bitince tamamen kapatıp yeniden açın. Uyumlu bağlantı olmadan başlamış oturumlara sonradan bağlanılamaz.

- **Linux** üzerinde `/usr/bin/chatgpt` veya `/opt/chatgpt/chatgpt` üzerinden çalışan, tanınan ChatGPT kurulumları desteklenir. Terminalde `~/.local/bin` altındaki başlatıcının önceliği olmalıdır. Farklı yollar veya kabuklar bu bağlantıyı kullanmayabilir.
- **Windows** üzerinde doğrudan tanınan uygulamayı hedefleyen, ek parametresiz kişisel masaüstü ve Başlat menüsü kısayolları desteklenir. Terminalden ortak bağlantı yalnız Linux’ta çalışır.
- **Geri almak için** QuotaWing’i taşımadan veya kaldırmadan önce bağlantıyı kapatın. İki otomasyon seçeneği kapanır ve yönetilen başlatıcılar geri yüklenir. Elle değiştirdiğiniz kısayolları ayrıca kontrol edin. Linux’ta özgün dosyalar geri alınana kadar başlatıcının yanında `.quotawing-original-*` adıyla tutulur.

**Otomatik hesap geçişi** ve **kesilen görevleri aynı hesapta sürdürme** ayrı ayrı açılır. İkisi de başlangıçta kapalıdır. Otomatik geçiş beş saatlik kota %5 veya altına düşünce devreye girer. Yalnız haftalık sınır olduğu doğrulanırsa haftalık kotayı izler. Hedef hesabın doğrulanmış, arşiv dışında ve ilgili her dönemde %10’dan fazla kotaya sahip olması gerekir. Eksik veriler ve güvenle kesilemeyen işlemler geçişi engelleyebilir.

**Yanıt veya onay bekleyen görevler** diğer projelerin geçişini engellemez. QuotaWing geçiş sırasında bu görevleri duraklatır ve kontrol etmeniz için işaretler. Yanıt göndermez, onay vermez ve bu görevleri kendiliğinden sürdürmez. İlgili Telegram bildirimi açıksa ayrı bir uyarı gönderir. Geçişten sonra eski düğmeler geçersizdir. İsteği ChatGPT’de kontrol edin.

**Hesaplar → Hesap ayrıntıları → Otomatik geçişten hariç tut** seçeneğini açıp **Düzeni kaydet** düğmesine basın. Hesap listede kalır ve elle seçilebilir. Sınıra gelince diğer uygun hesaplara geçiş devam eder.

Codex, %5’ten fazla kota görünürken de çalışma alanı kredisinin veya kullanım hakkının tükendiğini bildirebilir. Bu bildirim de geçişi başlatır. QuotaWing, bağlı oturumda kota hatasıyla duran işleri sürdürmeden önce son turu ve hedefi doğrular. Elle duraklatılan hedefleri ve başka hatalarla sonlanan işleri başlatmaz. Kullanım hakkı tükenen çalışma alanını bir sonraki kota yenilenmesine kadar otomatik seçimin dışında tutar ve yeniden seçmeden önce kotayı doğrular.

Haftalık kotanın tamamen tükenmesi de geçişi başlatır. Eşikte uygun hesap yoksa QuotaWing güvenle kesilebilen görevleri kaydeder, yönettiği ChatGPT ve Codex oturumunu kapatır ve açık kaldığı sürece kotaları denetler. Kota yenilendiğinde önceki hesap da uygunsa yeniden seçilebilir. QuotaWing yeniden başlasa bile bekleme kaydı korunur. Hesap ya da görev kimliği doğrulanamazsa otomatik devam durur. Ayarlar → Genel bölümünden kurtarma kaydını temizlemeden önce hesabı ve kesilen görevleri kontrol edin.

> [!WARNING]
> Geçiş çalışan bir komutu kesebilir. ChatGPT yeniden açıldığında görevler başka bir hesapta, hatta başka bir ekipte sürdürülebilir. Bağlı tüm projeler kapsama girer. Görev geçmişi farklı bir çalışma alanına aktarılabilir. Yarım kalan komutları tekrarlamadan önce hangi işlemlerin tamamlandığını kontrol edin. Kesintisiz çalışma ve görev kurtarma garantisi yoktur.

Otomasyonu açmadan önce geçerli [OpenAI kullanım koşullarını](https://openai.com/policies/row-terms-of-use/), [Avrupa koşullarını](https://openai.com/policies/eu-terms-of-use/) veya [kurumsal sözleşmeyi](https://openai.com/policies/services-agreement/) inceleyin. Kullanım sınırlarını aşmaya yönelik kısıtlamalar otomatik geçiş için de geçerli olabilir. Yalnız yetkili olduğunuz hesapları ve iş akışlarını kullanın. Yetki belirsizse otomasyonu kapalı tutun.

## Telegram · isteğe bağlı

**Ayarlar → Bildirimler → Telegram** bölümüne yalnız sizin kullandığınız bir botun anahtarını girin ve **Eşleştir** seçeneğine basın. Görünen kodu üç dakika içinde botunuza özel mesaj olarak gönderin. Deneme mesajıyla sohbeti doğrulayın. QuotaWing açıkken iletileri kontrol eder. Aynı botu başka bir uygulama veya webhook kullanmamalıdır.

Başlangıçta Telegram bağlantısı kapalıdır. Bildirim başlığında durum simgesi ve kısa bir açıklama görünür. Görev ve proje kodları gösterilmez. Ayrıntıları açarsanız proje adı, sorular, seçenekler, komutlar, dosya yolları ve istenen izinler eşleştirilmiş sohbete gönderilir. Bunlar özel bilgiler içerebilir.

Seçim ve onay için mesajın altındaki düğmeleri kullanın. Uzun veya açıklamalı seçenekler numaralıdır. Yanıt iletildiğinde kısa bir soru alıntısı ve düğmeyle seçtiğiniz cevap görünür. Bot yazılı yanıtınızı tekrarlamaz. Yazılı yanıt kabul eden sorularda ilgili mesaja **Yanıtla** ile cevap verin. Durum sorgusu açıksa **Bekleyenleri yenile** düğmesi veya `/status` ile süresi dolmuş ancak hâlâ bekleyen istekleri yenileyebilirsiniz. Duraklatılmış hedefleri sürdürme seçeneği ayrıca açılır. Yanıtlar ve tek seferlik onaylar **tüm bağlı hesap ve projelerdeki** gerçek işleri etkileyebilir.

**Telefondan başlayın.** Eşleştirilmiş özel sohbete `/menu` yazın. Yönetim için durum sorgusu ve ayrıntılı yanıtlar açık, gizlilik modu kapalı olmalı. Bilgisayar uyanık, QuotaWing ve bağlı Codex çalışıyor olmalı.

| Menü                              | Yapabilecekleriniz                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------- |
| Yönetim paneli · `/panel`         | Bağlı projeleri, karar bekleyen işleri, son etkinlik türünü ve varsa plan adımlarını görün. |
| Görev durumu · `/status`          | Bekleyen kararları bulun ve süresi dolan istekleri yenileyin.                               |
| Projeler · `/projeler`            | Proje seçin. Konuşma açın, mesaj gönderin, geçmişi ve son işlemleri inceleyin.              |
| Codex oturumları · `/oturumlar`   | Açık bir konuşmaya hemen yazın veya sonucunu bekleyin.                                      |
| Takip ve raporlar · `/rapor`      | Bildirimleri seçin, rapor ve hareketsizlik sürelerini ayarlayın.                            |
| Hesaplar ve kotalar · `/hesaplar` | Hesapları ve son kota ölçümlerini görün.                                                    |

**Uzaktan takip kur** seçeneğini onayladığınızda sekiz bildirim açılır. Saatlik rapor ve 30 dakikalık hareketsizlik uyarısı başlar. Süreleri ayrı ayrı kapatabilir veya 15, 30, 60 ve 120 dakika arasından seçebilirsiniz. Sessiz çalışan bir komut da uyarıya neden olabilir. Aynı görevde yeni etkinlik görülene kadar uyarı tekrarlanmaz.

**Takip et** yıldızladığınız proje klasöründe gözlenen turların sonuçlarını otomatik gönderir. Seçim yeniden başlatmada korunur ve aynı klasördeki hesap geçişlerini kapsar. En az bir yıldız varsa raporlar ve hareketsizlik uyarıları bu projelerle sınırlanır. Soru ve onay gibi genel bildirimler tüm bağlı projelerde geçerlidir.

**Yeni oturum.** Durum sorgusu ve ayrıntılı yanıtlar açıkken eşleştirilmiş özel sohbette `/projeler` yazın. ChatGPT kapalıysa **ChatGPT’yi aç** düğmesine bir dakika içinde dokunun. Bağlantı kurulduğunda **Projeler**’e tekrar dokunun. Bilgisayarın ve QuotaWing’in açık, masaüstü bağlantısının etkin olması gerekir. Kota bekleme ve hesap geçişi sırasında uzaktan başlatma kapalıdır.

Codex’e eklenmiş projeler hiç konuşmaları olmasa da listelenir. Projeyi ve birden çok klasörü varsa çalışma klasörünü seçin. **＋ Yeni konuşma** düğmesine dokunup ilk mesajınızı beş dakika içinde botun mesajına yanıt olarak gönderin. Proje ana klasörü ayarı gerekmez. **Klasörler ve diğer konuşmalar** altında eski konuşmalara ve varsa yerel proje klasörlerine ulaşabilirsiniz.

**Konuşma yönetimi.** Etkin hesabın erişebildiği arşivlenmemiş konuşmalar gösterilir. **Mesajlar ve işlemler** ile önceki turlara gidin. Komut çıktısının son 2.000 karakteri gösterilebilir. Hassas içerik kalabilir. **Durdur** ve **Duraklat** çalışan turu keser ve etkin hedefi duraklatır. Duraklatma sonrası **Sürdür** kısayolu için yerel sürdürme iznini açın. Hedefsiz iş aynı konuşmada yeni bir turla devam eder. Önceki komutlar geri alınmaz. Bekleyen kararları kendi kartlarından yanıtlayın. Hedefi olmayan boşta bir konuşmada **Hedef belirle** seçeneğini kullanın.

**Dosyalar ve ekran.** Masaüstünde Telegram ayarlarına proje ana klasörünün tam yolunu girerseniz altında yeni proje açabilir, alt projelerde **Projeye yükle** ve **Dosya al** seçeneklerini kullanabilirsiniz. Tek dosya sınırı 10 MB. Desteklenen fotoğraf ve belgeler projenin `Telegram` klasörüne benzersiz adla kaydedilir. Dosyalar kendiliğinden çalıştırılmaz. Gizli yollar ve bağlantılar seçilemez. Ekran görüntüsü için ayrı yerel izni açın. Her gönderimde içeriği kontrol edip onaylayın. İşletim sistemi bilgisayar başında ekran paylaşım onayı isteyebilir.

**Hesaplar ve kotalar.** Gizlilik modu kapalı, durum sorgusu ve ayrıntılı yanıtlar açıkken `/hesaplar` ile kayıtlı hesapların adını, e-posta adresini, planını ve kalan 5 saatlik ve haftalık kotalarını görün. Etkin hesap başta yer alır. Listeyi onar hesaplık sayfalar halinde gezebilirsiniz. **Yenile** QuotaWing’in son ölçümlerini tekrar okur. Codex kapalıyken de çalışır. Eski ölçümler **Güncel değil**, bildirilmeyen kotalar **Veri yok** olarak gösterilir.

**Oturuma mesaj gönderme.** Telegram ayarlarında durum sorgusunu ve ayrıntılı yanıtları açın. Gizlilik modu kapalıyken eşleştirdiğiniz özel sohbette `/oturumlar` yazın. Proje ve konuşma başlığından oturumu seçin. Çalışan bir oturumu seçtiğinizde o turun final yanıtı otomatik gelir. Komut göndermek için botun seçim mesajını beş dakika içinde **Yanıtla** ile yanıtlayın. Sonuç mesajında varsa **Aynı konuşmaya yaz** düğmesini kullanın veya oturumu yeniden seçin.

Mesaj etkin tura eklenir veya boşta olan konuşmada yeni tur başlatır. QuotaWing’in geçişte ayırdığı konuşmalar da son turları doğrulanırsa listelenir. Komut, izin ve dosya onayları kendi düğmeleriyle verilir. Kota beklerken Codex kapalıysa liste salt okunurdur. Bot yalnızca takip ettiğiniz turun final metnini gönderir. Bu metin özel bilgiler içerebilir. Her bölümde proje adı ve varsa konuşma başlığı yer alır. Uzun yanıtlar numaralı parçalar halinde gelir. Gönderim kesilirse bot Telegram’ın henüz onaylamadığı parçadan devam eder. Bağlantıyı kesmek veya durum sorgusunu ya da ayrıntıları kapatmak sonuç takibini siler.

[Bot sohbetleri](https://core.telegram.org/bots/faq) uçtan uca şifrelenmez. Telegram hesabınızı koruyun. Bot anahtarını ve eşleştirme kodunu paylaşmayın. **Bağlantıyı kes** iletişimi durdurur. **Verileri sil** yerel anahtarı ve tercihleri kaldırır. Anahtar açığa çıktıysa [BotFather](https://t.me/BotFather) üzerinden iptal edin. Önceki mesajları Telegram’dan ayrıca silin.

## Gizlilik ve kurtarma

- **Yerel veriler.** Hesapların oturum bilgileri `~/.quotawing/codex.db` içinde sistem kasasının koruduğu anahtarla şifrelenir. Etiketler, kullanım geçmişi, ayarlar ve günlükler okunabilir durumda kalabilir. Linux’ta `~/.config/quotawing`, Windows’ta `%APPDATA%\QuotaWing` ve Codex’in `auth.json` dosyası dahil tüm kullanıcı profilini koruyun. Gizlilik modu hesap ayrıntılarını maskeler ve Telegram iletilerini özetlerle sınırlar.
- **Yedekleme.** **Ayarlar → Veriler → Yedek oluştur** bölümünde en az 12 karakterlik parola belirleyin. Doğrulanmış `.cax` arşivini ve parolasını ayrı tutun. Yedek oturumları, hesap adlarını, sıralamayı ve öncelikleri içerir. Uygulama tercihleri, geçmiş ve bot anahtarı yedeğe girmez. Zamanlanmış yedekleme uygulama açıkken çalışır.
- **Geri yükleme.** Kasanın kilidini açın, **Yedeği incele** ile kayıt sayılarına bakın ve iki dakika içinde **Yeni hesapları ekle** seçeneğini kullanın. Mevcut hesaplar ve etkin oturum korunur. Süresi dolmuş oturumlara tekrar giriş yapın. Kaybolan yedek parolası kurtarılamaz. Kasaya erişemiyorsanız verileri değiştirmeden önce erişimi düzeltin.
- **Kaldırma.** Bağlantıları kapatıp **Ayarlar → Kaldırma → Kaldırmaya hazırla** yolunu izleyin. Varsayılan seçenek verileri korur. Kalıcı silmeyi yalnızca yedeği doğruladıktan sonra seçin. Ardından paketi kaldırın veya ZIP klasörünü silin. Dışa aktardığınız yedekleri ayrıca yönetin.

## Lisans

QuotaWing kodu ve özgün görselleri [MIT](LICENSE) lisanslıdır. [Public Sans](src/assets/fonts/OFL.txt) ve [Manrope](src/assets/fonts/Manrope-OFL.txt) kendi lisanslarını korur. Paketlerde `resources/THIRD_PARTY_NOTICES.txt` ile Electron ve Chromium bildirimleri bulunur. Yazılım lisansı üçüncü taraf hizmetleri kullanma hakkı vermez.
