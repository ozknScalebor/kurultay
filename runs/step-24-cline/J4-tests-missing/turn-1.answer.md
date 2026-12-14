İncelememi yapacağım: önce `pdfsam-ui-components` modülünde seçim tablosu (selection table) bileşenini ve mevcut unit testlerini bulup içeriğini okuyacağım, sonra eksikleri analiz edeceğim.

Ana sınıfı ve mevcut testleri okuyarak karşılaştırma yapacağım.

Şimdi diğer SelectionTable varyant testlerini ve yardımcı sınıfları da okuyarak hangi davranışların hiç kapsanmadığını netleştireceğim.

Birkaç kontrolü daha yapıyorum: `SetPaceRequest`/`onDuplicate` kapsaması başka bir testte var mı, ayrıca `fallbackRequest` testinin nasıl çalıştığı ve yakın geçmişte SelectionTable'da neyin değiştiğini kontrol ediyorum.

Git geçmişi tek commit (shallow clone) olduğu için bilgi vermiyor. Şimdi şüphelendiğim `fallbackRequest` testini gerçekten çalıştırıp doğrulamak için ortamı kontrol edeceğim ve `MultipleSelectionPaneTest`'in kapsamına bakacağım.

Java 17 var; Maven'in olup olmadığını ve Maven wrapper'ı ayrıca kontrol edeceğim.

Maven mevcut. Şimdi şüphelendiğim `fallbackRequest` testini çalıştırarak canlı doğrulama yapacağım; bu sırada pom'daki test konfigürasyonuna da bakacağım.

Derleme `pdfsam-i18n` modülünde ortamda `msgcat` (gettext) olmadığı için tıkandı. Daha önce derlenmiş artifact'lar yerel Maven deposunda var mı diye bakıp, `-am` olmadan doğrudan test modülünü derlemeyi deneyeceğim.

`pdfsam-i18n` zaten yerel repoda kurulu; üst modülleri (`model`, `persistence`, `themes`, `test`, `core`) yerel repoya kurup testi doğrudan çalıştırmayı deneyeceğim. Önce `pdfsam-ui-components` pom'unun bağımlılıklarını ve test yapılandırmasını hızlıca kontrol ediyorum.

`pdfsam-ui-components`; `core`, `persistence`, `model`, `i18n` ve test için `pdfsam-test` gerektiriyor. Üst modülleri yerel repoya kurup, sonra şüpheli testi çalıştıracağım.

Maven JVM'i başlarken Java 25 (major 69) ile derlenmiş bir sınıf okuyamıyor gibi. JAVA_HOME ve pom'daki Java sürümü ayarlarını kontrol edeceğim.

CI, Java 25 kullanıyor; bu makinede ise sadece JDK 17 görünüyor. Yine de runner cache'inde başka JDK var mı diye kontrol edip pom'daki release seviyesini doğrulayacağım.

JDK 25 mevcut. Üst modüllerin birbirlerine ve `pdfsam-fonts`/`pdfsam-service` gibi eksik olabilecek modüllere bağımlılıklarını kontrol ediyorum.

Arama XML dosyalarını kapsamıyor olabilir; pom'ları doğrudan okuyorum.

Bağımlılık zinciri netleşti (`model`, `persistence`, `themes`, `test`, `core` yeterli; `i18n` yerel repoda var). JDK 25 ile üst modülleri kuruyorum.

`ci-javafx-provided` profili (env.CI=true) JavaFX'i `provided` yapıyor; Temurin JDK'da JavaFX gömülü olmadığı için derleme başarısız. Profili devre dışı bırakıp yeniden deniyorum.

Profil devre dışı bırakma çalışmamış olabilir. Aktif profilleri ve temalar modülünün pom'unu kontrol edeceğim.

`pdfsam-themes`'ın neden `javafx.base` istediğini anlamak için module-info dosyalarını kontrol ediyorum.

Derleme hatasının kökenini anlamak için `pdfsam-i18n` modül tanımına ve mevcut önceden derlenmiş çıktılara bakıyorum.

`pdfsam-i18n`'in `requires transitive javafx.base` olduğu doğrulandı. Yerel repodaki kurulu i18n pom'unun JavaFX scope'una bakıyorum; sorun oradan kaynaklanıyor olabilir.

İki olasılık var: profil hâlâ aktif veya JavaFX jar'ları yerel repoda yok. İkisini de kontrol ediyorum.

`env.CI=true` olduğu için profil aktif ve JavaFX `provided` oluyor (geçişsiz olduğu için `themes`'e ulaşmıyor). Çözüm: bu shell'de `CI` değişkenini kaldırıp profili devre dışı bırakmak.

Üst modüller kuruldu. Şimdi şüphelendiğim `fallbackRequest` testini çalıştırıyorum.

Çıktı PowerShell'in stderr sarmalaması yüzünden kayboldu. Çıktıyı dosyaya yazdırıp okuyacağım.

İlginç: `fallbackRequest` testi bu koşuda geçti. İlk koşuda exit code 1 almıştım — bunun bu test yüzünden mi olduğunu ve testin flaky olup olmadığını ayırt etmem lazım. İki şeyi paralel yapıyorum: eventstudio'nun broadcast semantiğini inceliyorum ve tüm `SelectionTableTest` sınıfını çalıştırıyorum.

Komut 30 sn'de zaman aşımına uğradı (test sınıfı çalışması dakikalar sürüyor). Arka planda başlatıp dosyayı yoklayarak takip edeceğim. Önce sürecin durumuna ve eventstudio bytecode'una bakıyorum.

`Station.broadcast` daha altta başka sınıfa delege ediyor. `Supervisor`/`Station` bytecode'una bakıp, arka planda tam test koşusunu (Start-Process ile) yeniden başlatıyorum.

Önemli bulgu: eventstudio bytecode'ında "sticky event" davranışı var — dinleyici yokken broadcast edilen olaylar kuyruğa atılıyor ve dinleyici eklendiğinde teslim ediliyor. Bu, `fallbackRequest` testinin neden geçtiğini açıklıyor. Şimdi arka plandaki tam test koşusunun sonucunu yokluyorum.

Test çalışması sürüyor. Biraz daha bekleyip sonucu kontrol edeceğim.

Test sınıfı başladı ama ~8 dakikadır bitmedi — muhtemelen NoHeadless TestFX testleri bu ortamda etkileşimli masaüstü gerektiriyor. CI'nın testleri nasıl koşturduğuna bakıyorum.

CI, Windows'ta gerçek masaüstü oturumunda `mvn verify` çalıştırıyor. Koşunun bitmesi için biraz daha bekleyip yokluyorum.

Koşu takıldı (~8 dk). Surefire fork JVM'ine jstack atarak hangi testin takıldığını tespit edeceğim.

Fork JVM, TestFX sürükle-bırak testlerinden birinde (`dropTo → moveTo → waitForFxEvents`) kilitlenmiş — bu ortamda pencere arası sürükleme etkileşimi takılıyor (CI'da Windows'ta geçiyor). Süreci öldürüp, sürükleme testlerini dışlayan bir alt küme çalıştıracağım.

Alt küme koşusu arka planda başladı. Beklerken analiz için son birkaç kontrolü yapıyorum: `PaceColumn`'ın varlığı ve modüldeki test dosyalarının tam listesi.

`PaceColumn`'ın kendi testi var ama tablonun `onSetPace`/“Set as pace for all” davranışının testi yok. Alt küme test koşusunun sonucunu kontrol ediyorum.

Alt küme koşusu tamamlandı: **35 test, 0 hata**. Toplam test sayısını ve build sonucunu teyit edip raporu netleştireceğim.

Doğrulamalar tamam. İşte bulgularım:

## Evet, eksikler var — ve en büyüğü oldukça kritik

`SelectionTableTest`'te şu an **41 `@Test` var (40'ı aktif)**; bunları JDK 25 ile bu makinede çalıştırarak doğruladım: sürükleme testleri hariç **35 test koştum → BUILD SUCCESS, 0 hata**. Yani mevcut testler sağlam; soru **nelerin hiç kapsanmadığı**.

### 🔴 En büyük açık: `onDuplicate` hiç test edilmiyor
- `SelectionTableTest`'teki tek gerçek duplicate testi **yorum satırına alınmış** (382–389. satırlar: `/* @Test public void duplicate() ... */`).
- `clearInvalidatesDuplicatedItems` sadece "Duplicate" menüsünü açıp temizleme akışını test ediyor; çoğaltma davranışını assert etmiyor.
- `SelectionTableWithoutDuplicateTest` ise sadece menünün *olmadığını* doğruluyor.
- Sonuç: `onDuplicate`'in 4 dallı switch mantığı — TOP/BOTTOM'da `addFirst`/`addLast` sırası, UP'da `min(index)`, DOWN'da `max(index)+1`, `.reversed()` ile ters sırada ekleme — **hiçbir otomatik testle korumalı değil**. Bu mantıkta bir regresyon testleri yeşil kalır.

### 🔴 `onSetPace` / "Set as pace for all" tamamen kapsansız
- Modülde `SetPaceRequest`'i kullanan **hiçbir test yok**. Tüm testler tabloyu `PaceColumn` olmadan kuruyor; dolayısıyla `initTopSectionContextMenu(hasPace=true)` dalı, menü aksiyonu ve `onSetPace` listener'ı çalışmıyor bile. Oysa birebir karşılığı olan `pageRangesForAllByContextMenu` için test var.

### 🟠 Menülerin enable/disable durum yönetimi assert edilmiyor
`selectionChangedConsumer` zinciri her menüyü seçime göre açıp kapatıyor ama hiçbir test bunu doğrulamıyor:
- Çoklu seçimde "Set destination"/"Document properties"/"Open" disabled olmalı,
- Seçim temizlenince "Remove"/"Copy to clipboard" disabled olmalı,
- `unlockSelected`'ın `Bindings.createBooleanBinding`'i (yalnızca ENCRYPTED satır seçiliyken aktif) hiç test edilmemiş.

### 🟠 Klavye kısayollarının hiçbiri test edilmiyor
Tüm aksiyonlar yalnızca menü tıklamasıyla test edilmiş. `DELETE` (silme), `ALT+↑/↓/HOME/END` (taşıma), `CTRL+U` (unlock), `CTRL+C` (kopyalama) gibi accelerator'ların hiçbiri için `robot.push()` tabanlı test yok.

### 🟠 Sürükle-bırak güvenlik ve kenar durumları
- `draggedIndices`'in "yalnızca bu tablodan başlayan sürüklemeleri kabul et" garantisi (başka tablodan/uygulamadan gelen MIME içerikli sürüklemenin **reddedilmesi**) test edilmemiş — bu bilinçli bir güvenlik tasarımı (javadoc'ta da vurgulanmış).
- `dropsOnFirstIndex` yalnızca `hoverIndex == 0` olduğunu assert ediyor; **öğelerin o index'e gerçekten eklenmesi** (`onLoadDocumentsRequest`'teki `dropIndex` hesabı) uçtan uca doğrulanmıyor.
- `drag-hovered-row-top/bottom` pseudo-class'ları, satırın üst/alt yarısı semantiği, placeholder'ın drag enter/exit'te enable/disable olması ve `dragConsume`'un dosyasız dragboard'ı yutması test edilmemiş.

### 🟡 Daha küçük eksikler
`copySelectedToClipboard` içeriği (yalnızca boş değil kontrolü; "path, boyut, sayfa" formatı doğrulanmıyor), `saveStateTo` tarafında `range/step/reverse` anahtarları (yalnızca restore tarafı testli), `onMoveSelected` sonrası `scrollTo`, `onRemoveSelected`'daki `requestFocus()`, `showPasswordFieldPopup`'ın `reqNode == this` / scene-null dalları.

### Test kalitesi gözlemleri
- `logEventOnclickOn`, `iconsAreShown`'ın birebir kopyası (adı `ShowLogMessagesRequest`'i çağrıştırıyor ama aynı ikon iddialarını tekrarlıyor) — ya silinmeli ya gerçek amacına dönüştürülmeli.
- `fallbackRequest` ancak eventstudio'nun "sticky event" semantiğiyle geçiyor: dinleyici yokken broadcast edilen olay kuyruğa atılıyor ve dinleyici eklenince teslim ediliyor (jar'ın bytecode'unda doğruladım). Çalışıyor ama kırılgan görünümlü; ilk koşumda bir kez hata aldı, tekrarında geçti.

### Doğrulama notu
Tam sınıfı koşturduğumda 5 sürükleme testinden biri bu ortamda `dropTo → waitForFxEvents` üzerinde kilitlendi (jstack ile tespit ettim); CI'da gerçek masaüstünde geçiyorlar. Kilitlenmeyen 35 testin tamamı geçti — yani eksikler "kırmızı test" olarak görünmüyor, tamamen **yazılmamış testler**.

Önerim, öncelik sırasıyla: (1) yorumdan çıkarılıp 4 `DuplicateType` için ayrı testler halinde yeniden yazılması, (2) `PaceColumn`'lı bir kurulumla `onSetPace` testi, (3) menü disable durum testleri, (4) yabancı tablodan sürükleme reddi. İstersen bu testleri yazabilirim.