Last Modified sütununu da kaldırıyorum; bu sütunla birlikte `LongColumn` import'u da kullanılmaz hale gelecek, onu da temizleyeceğim.

Dosyanın son halini kontrol ediyorum.

Last Modified sütunu da kaldırıldı.

**Değişiklik:** `ExtractSelectionPane.java:43-45` — tablodaki `LongColumn.LAST_MODIFIED` sütunu silindi; artık kullanılmayan `LongColumn` import'u da temizlendi. Extract aracının dosya tablosunda kalan sütunlar: **Name** ve **Pages** (yükleniyor göstergesiyle birlikte).

**Doğrulama:** Önceki turda olduğu gibi offline Maven derlemesi üst POM (`com.soberlemur:soberlemur-parent:1.0.26`) yerel depoda bulunmadığından çalıştırılamıyor; derleme/test kontrolü yapılamadı. Değişiklik yalnızca varargs argümanı silme + kullanılmayan import temizliği olduğundan derleme sorunu beklenmiyor — bağımlılıklar indirildikten sonra `mvn -pl pdfsam-tools/pdfsam-extract test` ile doğrulanabilir.