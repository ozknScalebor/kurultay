"Last modified" sütununu da kaldırıyorum; `LongColumn` importu artık hiç kullanılmayacağı için onu da silmem gerekecek.

Dosyanın son halini kontrol edeyim:

"Last modified" sütunu da kaldırıldı.

**Yapılan değişiklikler** — `ExtractSelectionPane.java` (pdfsam-extract):

- Kurucudan `LongColumn.LAST_MODIFIED` çıkarıldı; tabloda artık yükleme göstergesi, dosya adı (`FileColumn.NAME`) ve sayfa sayısı (`IntColumn.PAGES`) kalıyor.
- Artık hiçbir yerde kullanılmayan `LongColumn` importu silindi (modül genelinde `LongColumn` referansı kalmadığını doğruladım).

**Not:** Bu makinede Maven derlemesi çalıştırılamadığı için (yerel depoda `com.soberlemur:soberlemur-parent:1.0.26` eksik, indirme yasak) kontrol statik yapıldı; derlemeyi kendi tarafınızda teyit edebilirsiniz.