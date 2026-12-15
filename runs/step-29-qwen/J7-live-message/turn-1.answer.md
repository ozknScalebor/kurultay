Extract aracındaki dosya tablosunda Size sütununu arayıp kaldıracağım. Önce ilgili dosyayı bulayım.

Tabloyu buldum: `ExtractSelectionPane` içinde sütunlar `NAME, SIZE, PAGES, LAST_MODIFIED` şeklinde. Şimdi Size sütununu kaldırıp testte buna dair bir referans var mı diye bakayım.

Testte SIZE referansı yok. Şimdi sütunu kaldırıyorum.

Değişikliği doğrulamak için dosyanın son haline bakıyorum.

Derlemenin sorunsuz olduğunu doğrulamak için modülü offline Maven ile derlemeyi deneyeceğim (internet erişimi olmadan, yerel önbellek varsa çalışır).

Size sütunu kaldırıldı.

**Değişiklik:** `pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java:44` — Extract aracının dosya tablosundaki `LongColumn.SIZE` sütunu silindi. Tablo artık `Name, Pages, Last Modified` (+ yükleniyor göstergesi) sütunlarını gösteriyor. `LongColumn` import'u `LAST_MODIFIED` tarafından hâlâ kullanıldığı için kaldırılmadı; test dosyasında (`ExtractSelectionPaneTest.java`) sütunlara dair bir referans yoktu.

**Doğrulama:** `mvn -o -pl pdfsam-tools/pdfsam-extract compile` ile offline derleme denedim, ancak yerel Maven deposunda üst POM (`com.soberlemur:soberlemur-parent:1.0.26`) bulunmadığı için derleme başlamadı. İnternetten bağımlılık indirmem bu bilgisayarda yasak olduğundan derleme/test doğrulaması yapılamadı — bağımlılıklar indirilip `mvn -pl pdfsam-tools/pdfsam-extract test` çalıştırılarak kontrol edilebilir. Değişikliğin kendisi tek satırlık bir varargs argümanı silme olduğundan derleme sorunu yaratma riski düşük.