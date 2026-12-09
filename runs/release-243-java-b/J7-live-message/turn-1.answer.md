Extract aracının dosya seçim tablosundan Size ve (istek güncellendiği için) Last Modified sütunlarını kaldırdım.

Değişiklik:
- pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java: kurucudaki sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; tablo artık yalnızca `new LoadingColumn(ownerModule), FileColumn.NAME, IntColumn.PAGES` sütunlarını içeriyor (İndexColumn her zaman SelectionTable tarafından ekleniyor). Artık kullanılmayan