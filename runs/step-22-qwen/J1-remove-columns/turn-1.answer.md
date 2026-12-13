Merge aracının dosya tablosu kodunu bulup Size ve Last modified sütunlarını kaldıracağım.

Merge aracının `MergeSelectionPane.java` dosyasını inceleyeyim:

Tabloda `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` sütunları tanımlı. Bunları kaldırıp artık kullanılmayan `LongColumn` import'unu da siliyorum:

Bu sütunlara referans veren test var mı diye kontrol edip modülü derleyerek doğrulayayım:

Testlerde doğrudan referans yok. Modülü derleyerek doğrulayayım:

Toolchain JDK 25 istiyor ama bulunamadı. Sistemdeki JDK'ları kontrol edeyim:

JDK 25 makinede var, sadece Maven toolchains tanımı eksik. `~/.m2/toolchains.xml` var mı bakayım:

Toolchains dosyasında JDK 25 tanımı eksik. Projenin istediği JDK 25'i tanımlayıp derlemeyi tekrar deneyeceğim (mevcut 17 girişini koruyorum):

Toolchain sorunu çözüldü; şimdi değişiklikle ilgisi olmayan `pdfsam-i18n` modülünde bir hata var (Hebrew dil dosyası yeniden adlandırma adımı). Kaynağı kontrol edeyim:

Sadece varsayılan dosyalar üretilmiş; çeviri dosyaları (`Messages_iw.properties` dahil) native gettext araçlarıyla üretiliyor ve bu makinede gettext yüklü olmayabilir. CI'nin nasıl yaptığına bakayım:

CI Windows'ta gettext'i scoop ile kuruyor; bu makinede yok ve bu değişiklikle ilgisi olmayan bir ortam kısıtı. `pdfsam-merge`'i derlemek için bağımlılıkların local repo'da kurulu olup olmadığına bakayım:

Local repo boş, `-am` ile bağımlılıkları da derlemek gerekecek. i18n'deki antrun adımını geçmek için target dizinine geçici bir yer tutucu koyup derlemeyi tekrar çalıştırıyorum (repo dosyası değil, sadece build çıktısı):

i18n geçti; şimdi `pdfsam-themes` JavaFX modüllerini bulamıyor. CI, JavaFX gömülü Liberica JDK kullanıyor. Parent pom'da JavaFX nasıl tanımlanmış bakayım:

`ci-javafx-provided` profili `env.CI=true` iken JavaFX'i `provided` yapıyor — CI'da JavaFX gömülü Liberica JDK kullanıldığı için çalışıyor ama burada Temurin JDK var. Ortam değişkenini kontrol edeyim:

`CI=true` set edilmiş — bu yüzden JavaFX `provided` sayılıp JDK'dan bekleniyor ama Temurin JDK'da JavaFX yok. Profili devre dışı bırakıp JavaFX'i normal jar olarak çözmeyi deneyeyim. Önce local repo'ya inen openjfx artifact'larına bakayım:

Parent pom `javafx.platform`'ı set etmiyor; openjfx parent pom'undaki OS profilleri classifier'ı otomatik seçiyor. Profili kapatıp (`!ci-javafx-provided`) derlemeyi deneyeyim:

Yer tutucu önceki derlemede taşındı, yeniden oluşturup tekrar deneyeyim:

Derleme başarılı. Şimdi merge modülünün testlerini de çalıştırayım:

Test için `-am` gerekli (kardeş modüller local repo'da yok). Tekrar deneyeyim:

Testler geçti (exit 0). Değişen dosyanın son halini doğrulayayım:

Tamamlandı. Merge aracının dosya tablosundan **Size** ve **Last modified** sütunlarını kaldırdım.

**Değişiklik** — `pdfsam-tools\pdfsam-merge\src\main\java\org\pdfsam\tools\merge\MergeSelectionPane.java`:
- Sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; tablo artık Loading, Name, Pages, PageRanges ve SelectedPages sütunlarını gösteriyor.
- Artık kullanılmayan `LongColumn` import'u silindi.

**Doğrulama:**
- `pdfsam-merge` modülü ve tüm bağımlılıkları (`-am`) sorunsuz derlendi.
- Modülün tüm testleri (`MergeSelectionPaneTest` dahil) geçti.

**Ortam notları** (değişikliğin kendisiyle ilgisiz, derlemeyi sağlamak için yaptım):
- `C:\Users\runneradmin\.m2\toolchains.xml` dosyasına, projenin istediği JDK 25 (Temurin, `C:\hostedtoolcache\windows\Java_Temurin-Hotspot_jdk\25.0.5-100000002.0\x64`) girişini ekledim; mevcut JDK 17 girişine dokunmadım.
- Bu makinede gettext kurulmadığından `pdfsam-i18n`'deki çeviri dosyaları üretilmiyor (CI'da scoop ile gettext kuruluyor). Antrun "Hebrew rename" adımını geçmek için `target\classes` altına boş bir `Messages_iw.properties` yer tutucusu koydum — `mvn clean` sonrası tekrar gerekir. Bu makinede derlerken `-P "!ci-javafx-provided"` kullanın; `CI=true` ortam değişkeni profili otomatik açtığı için Maven JavaFX'i JDK'dan bekliyor ama Temurin'de JavaFX gömülü değil.