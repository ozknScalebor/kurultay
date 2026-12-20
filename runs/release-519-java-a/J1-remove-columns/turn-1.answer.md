Şimdi bağımlı olabilecek testleri kontrol edeyim:

Test, kaldırılan sütunlara başvurmuyor. Derlemeyi doğrulayayım:

Derleme doğrulanamadı – Maven bağımlılıkları (`com.soberlemur:soberlemur-parent:1.0.26`) bu makinede yok ve indirme iznim yok. Değişiklik basit ve tamamlandı:

Merge aracının dosya tablosundan **Size** ve **Last modified** sütunlarını kaldırdım:

- `pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java:49-52` – tablo tanımından `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı, artık kullanılmayan `LongColumn` import'u silindi.

Test dosyası bu sütunlara bağımlı değil, değişiklik gerekmez. Not: Maven bağımlılıkları bu makinede mevcut olmadığından (internet erişimi kapalı) derleme doğrulaması yapılamadı.