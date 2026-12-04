Extract aracının dosya tablosundan Size ve (güncellenen istekle birlikte) Last Modified sütunlarını kaldırdım.

Değişiklik:
- `pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`: Kurucudaki `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` parametreleri kaldırıldı; artık kullanılmayan `LongColumn` importu da silindi. Tabloda kalan sütunlar: Loading, Name, Pages ( davranış değişmedi).
- `pdfsam-tools/pdfsam-extract/src/test/java/org/pdfsam/tools/extract/Ex