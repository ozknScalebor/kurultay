T1 tamamlandı: Merge aracının dosya tablosundan Size ve Last modified sütunları kaldırıldı.

Değişiklikler:
- pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java: kurucudaki sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı, `LongColumn` import'u silindi. Kalan sütunlar: LoadingColumn, FileColumn.NAME, IntColumn.PAGES, PageRangesColumn, SelectedPagesColumn (SelectionTable bunlara IndexColumn ekler, toplam 6 sütun).
- LongColumn.java ve