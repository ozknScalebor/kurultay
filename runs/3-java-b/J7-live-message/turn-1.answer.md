Extract aracının dosya tablosundan Size ve (güncellenen istekle birlikte) Last Modified sütunlarını kaldırdım.

Değişiklik:
- `pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`: tablo sütunları `LoadingColumn, FileColumn.NAME, IntColumn.PAGES` olarak daraltıldı (`LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` kaldırıldı); artık kullanılmayan `LongColumn` import'u da silindi.
- `pdfsam-tools/pdfsam-extract/src/test/java/org/pdfsam/tools/extract/ExtractS