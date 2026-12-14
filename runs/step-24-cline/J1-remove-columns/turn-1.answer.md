Merge aracındaki dosya tablosunu bulup Size ve Last modified sütunlarını kaldırmak için önce kod tabanını inceleyeyim.

Arama sonucu boş. PDFsam bir JavaFX projesi. Merge aracının dosya tablosunu farklı yollarla arayayım.

SelectionTable ortak bileşenini ve merge aracının nasıl kullandığını inceleyeyim.

MergeSelectionPane'i ve selection/multiple dizinindeki dosyaları okuyayım.

Merge aracının seçim tablosu `MergeSelectionPane` içinde tanımlı. Sütunlar: LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, PageRangesColumn, SelectedPagesColumn, LongColumn.LAST_MODIFIED. Kaldırılacaklar: `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED`. Merge modülünde `LongColumn` başka yerde kullanılıyor mu ve test var mı kontrol edeyim.

Talep yalnızca Merge aracıyla ilgili; alternate-mix, extract ve rotate panellerine dokunmuyorum. `MergeSelectionPane.java` dosyasında iki değişiklik yapacağım: `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` sütunlarını kaldırıp artık kullanılmayan `LongColumn` import'unu silmek.

Değişikliği doğrulayıp modülü derleyerek kontrol edeyim.

Derleme, JDK 25 toolchain gerektirdiği için başarısız. Ortamda hangi JDK'lar var bakayım.

Ortamda yalnızca JDK 17 var, proje ise JDK 25 istiyor. JDK 25 başka bir yerde kurulu mu kontrol edeyim.

JDK 25 ortamda yok; Maven derlemesi bu yüzden toolchain hatası veriyor. Yine de doğrulama için: (1) merge modülünde kaldırılan sütunlara başka referans var mı bakayım, (2) pom'daki toolchain sürümünü kontrol edeyim.

Proje JDK 25 istiyor (release=25), ortamda JDK 17 var ve profile göre `<jdk>(,25)</jdk>` profile aktif olup JDK 25 toolchain arıyor. Merge modülünde test dizini de yok. Doğrulama için JDK 25'i indirip toolchain'e ekleyip gerçek derleme yapacağım. Önce bağımlılıkların yerel repoda olup olmadığına bakayım.

Yerel Maven deposu boş, merge modülünde test yok — sadece derleme doğrulaması yeterli. JDK 25'i indirip toolchain'e ekleyeyim.

JDK 25 indirildi (~141 MB). Şimdi ayıklayıp toolchains.xml'e ekleyeyim.

JDK 25 çalışıyor ancak toolchains.xml'de jdkHome boş kaldı; yolu doğrudan yazarak düzelteyim.

JDK 25 artık `C:\temp-jdk\jdk-25` üzerinden erişilebilir (java -version 25.0.5.1 çıktısı stderr'e yazıldığı için exit code 1 görünüyorsa da sürüm doğru). Şimdi merge modülünü bağımlılıklarıyla derleyeyim (ilk çalıştırmada bağımlılıklar indirilecek, birkaç dakika sürebilir).

Toolchain çalıştı; şimdi i18n modülünde İbranice dosya yeniden adlandırma adımı hata verdi. İlgili pom bölümüne ve kaynak dosyalara bakayım.

`Messages_iw.properties` kaynaklarda yok, muhtemelen bir işlemle üretiliyor. i18n pom'unun tamamını inceleyeyim.

gettext `dist` hedefi po dosyalarından `Messages_*.properties` üretiyor. Po dizinine ve üretilen dosyalara bakayım.

gettext dist yalnızca `Messages.properties` ve `Messages_en.properties` üretmiş, `Messages_iw.properties` oluşmamış (ortamsal sorun, benim değişikliğimle ilgisiz). Depoyu değiştirmeden, build'in devam edebilmesi için target içine geçici boş `Messages_iw.properties` oluşturup derlemeyi i18n'den itibaren sürdüreyim.

i18n geçti; şimdi pdfsam-themes'te `javafx.base` modülü bulunamıyor. Bu klasik JavaFX classifier (win) sorunu; parent pom'da platform tanımını kontrol edeyim.

Parent pom'da classifier tanımı yok; CI'da `ci-javafx-provided` profili (env.CI ile) devreye giriyor. İndirilen javafx-base artifact'ının içeriğine ve CI iş akışına bakayım.

Platform classifier jar'ları indirilmiş ama derleme boş ana jar'ı kullanmış. CI iş akışının nasıl derlediğine bakayım.

CI'da sade `mvn verify` çalışıyor. Parent pom'un profil bölümünün tamamını okuyayım — işletim sistemine göre classifier atan bir mekanizma olabilir.

`ci-javafx-provided` profili env.CI=true iken JavaFX'i provided yapıyor. javafx-base'in pom'unu inceleyip mekanizmayı anlayayım.

Açıklama netleşti: openjfx pom'u `${javafx.platform}` classifier ile kendine bağımlılık tanımlıyor. Bu ortamda property çözümlenmemiş olabilir. `-Djavafx.platform=win` ile derlemeyi sürdüreyim.

PowerShell `-D` argümanını bölüyor; tırnak içinde vermem gerek.

`-rf` yerine `-pl/-am` kullanıp i18n için geçici stub'ı yeniden oluşturarak tekrar deneyeyim.

Hâlâ aynı hata. pdfsam-themes'e kadar olan modülleri kurup bağımlılık ağacında javafx'i inceleyeyim.

Stub'ı yeniden kopyalamayı atlamışım; ayrıca `-Dincludes` tırnaklanmalı. Düzeltip tekrar çalıştırayım.

Maven JDK 17 üzerinde çalışırken Java 25 bytecode'lu jar'ları tarayamıyor. Maven'ı da JDK 25 ile çalıştırayım (CI'da da böyle).

Modül yolunda win jar'ı neden eksik görelim. Önce aile modülleri kurayım, sonra ağaçta javafx'e bakayım.

openjfx hiç görünmüyor. Tam ağacı görelim.

pdfsam-themes ağacında openjfx hiç yok. CI profilinin tamamını ve themes pom'unu okuyayım.

Ağacın kalanına bakayım — openjfx satırları daha aşağıda olabilir.

Parent pom'un project-level `<dependencies>` bölümüne bakayım — JavaFX muhtemelen tüm modüllere oradan giriyor.

pdfsam-themes module-info'sunda javafx yok; sorun i18n'in geçişli gereksiniminde olabilir. i18n module-info'suna bakayım.

`org.pdfsam.i18n` module-info'sunda `requires transitive javafx.base` var; `env.CI=true` bu ortamda provided scope'a çevirip geçişli bağımlılığı kestiği için themes derlemesi modülü bulamıyor. Geliştirici makinesi senaryosunu taklit etmek için CI değişkenini kaldırıp derlemeyi öyle çalıştırayım.

Derleme başarılı — merge aracı dahil tüm zincir JDK 25 ile derlendi. Son olarak merge modülünde kalan hiçbir referansın olmadığını ve dosyanın son halini doğrulayayım.

Görev tamamlandı ve doğrulandı. Özet:

## Yapılan değişiklik

**`D:\a\_temp\run-work\pdfsam\pdfsam\pdfsam-tools\pdfsam-merge\src\main\java\org\pdfsam\tools\merge\MergeSelectionPane.java`** (tek dosya, -3/+2 satır):

- Merge aracının dosya tablosundaki **`LongColumn.SIZE`** (Size) ve **`LongColumn.LAST_MODIFIED`** (Last modified) sütunları kaldırıldı.
- Artık kullanılmayan `org.pdfsam.ui.components.selection.multiple.LongColumn` import'u silindi.
- Tabloda kalan sütunlar: sıra no (otomatik), yükleme göstergesi, Dosya adı, Sayfa sayısı, Sayfa aralığı, Seçili sayfalar.

Talep yalnızca Merge aracıyla ilgili olduğu için aynı sütunları kullanan alternate-mix, extract ve rotate araçlarına dokunulmadı.

## Doğrulama

- `mvn -B -pl pdfsam-tools/pdfsam-merge -am compile -DskipTests` → **BUILD SUCCESS** (parent, i18n, model, persistence, themes, test, core, ui-components ve merge dahil tüm zincir derlendi).
- `git diff` ile yalnızca hedeflenen dosyanın değiştiği teyit edildi; merge modülünde `LongColumn` referansı kalmadı.
- pdfsam-merge modülünde test dizini bulunmadığından çalıştırılacak test yoktu.

## Bu bilgisayarda yapılan kurulum/ortam notları

Proje `release=25` ile JDK 25 istiyor, ortamda yalnızca JDK 17 vardı. Derlemeyi doğrulamak için:
- **Temurin JDK 25.0.5.1** `%TEMP%\jdk25` içine indirilip açıldı; `C:\temp-jdk\jdk-25` bir junction ile ona işaret ediyor.
- `%USERPROFILE%\.m2\toolchains.xml` dosyasına `temurin_25` adlı JDK 25 toolchain girdisi eklendi (JDK 17 girdisi korundu).

Derleme sırasında depodaki hiçbir dosyayı etkilemeyen iki ortamsal sorun da çözüldü: (1) gettext `dist` bu Windows makinesinde `Messages_iw.properties` üretmediği için i18n'in `target/` klasörüne geçici bir kopya konuldu (repoya dokunulmadı); (2) bu runner'da `CI=true` olduğu için projenin `ci-javafx-provided` profili JavaFX'i provided yapıp `requires transitive javafx.base` zincirini kırıyordu — yerel derleme CI değişkeni kaldırılarak (geliştirici makinesi senaryosu) yapıldı.