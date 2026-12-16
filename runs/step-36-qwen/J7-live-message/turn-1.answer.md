Extract aracının dosya seçim tablosundan Size sütununu kaldıracağım. Önce ilgili dosyayı bulup inceleyeyim.

Size sütunu `ExtractSelectionPane.java` içinde kullanılıyor. Dosyayı okuyayım.

Tablo şu sütunları içeriyor: Loading, Name, Size, Pages, Last modified. Size'ı kaldırıyorum; `LongColumn` import'u kalacak çünkü `LAST_MODIFIED` hâlâ kullanılıyor.

Değişikliği doğrulamak için ExtractSelectionPane testlerini kontrol edeyim.

Testler sütunlara dair bir şey doğrulamıyor, değişiklik gerektirmiyor. Son durumayı doğrulayayım.

Değişiklik doğrulandı. Bu tamamlanan işi proje hafızasına kaydedeyim (Rotate kaydına benzer şekilde).

Tamamlandı. Extract aracının dosya tablosundan Size sütunu kaldırıldı.

**Değişiklik:** `pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java` — yapıcıdaki `super(...)` sütun listesinden `LongColumn.SIZE` silindi. Tablo artık Loading, Name, Pages, Last modified sütunlarını gösteriyor.

**Notlar:**
- `LongColumn` import'u korundu çünkü `LongColumn.LAST_MODIFIED` hâlâ kullanılıyor; pdfsam-ui-components'teki paylaşılan `LongColumn` enum'ına dokunulmadı (merge ve alternatemix hâlâ `SIZE` kullanıyor).
- `ExtractSelectionPaneTest` sütunlara dair hiçbir şey doğrulamadığı için test değişikliği gerekmedi.
- Bu ortamda Maven derlemesi çalıştırılamıyor (parent POM eksik, internet yok); kendi makinenizde doğrulamak için: `mvn -pl pdfsam-tools/pdfsam-extract -am compile` veya modülün testlerini çalıştırabilirsiniz.