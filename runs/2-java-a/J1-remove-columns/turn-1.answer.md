Merge aracındaki dosya tablosundan Size ve Last modified sütunlarını kaldırdım.

Değişiklikler:
1. `pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java` — Kurucudaki sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; artık tablo: `#` (IndexColumn, SelectionTable tarafından eklenir) + Loading + Name + Pages + Page ranges + Selected pages (6 sütun). Artık kullanılmayan `LongColumn` import'u silindi. `LongColumn` enum'una dokunulmadı; alt