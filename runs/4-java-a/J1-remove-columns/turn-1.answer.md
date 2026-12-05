Merge aracının dosya tablosundan Size ve Last modified sütunlarını kaldırdım.

Değişiklik:
- pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java: kurucuda sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; artık sütunlar Loading, Name, Pages, Pages ranges, Selected pages (+ Index). Artık kullanılmayan `LongColumn` importu da silindi. `LongColumn` enumunun kendisine dokunulmadı; alternatemix/extract/rotate araçları hâlâ kullandığı için