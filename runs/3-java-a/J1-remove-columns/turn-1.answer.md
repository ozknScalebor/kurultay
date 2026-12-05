Merge aracının dosya tablosundan Size ve Last modified sütunlarını kaldırdım.

Değişiklikler:
- `pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java`: `MultipleSelectionPane` kurucusuna verilen sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; artık sütunlar Loading, Name, Pages, Page ranges, Selected pages (SelectionTable'ın kendi eklediği Index ile birlikte 6 sütun). Artık kullanılmayan `LongColumn` importu da silindi.
- `pdfsam-too