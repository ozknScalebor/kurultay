Merge aracının dosya tablosundan Size ve Last modified sütunlarını kaldırdım.

Değişiklik:
- pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java: `super(...)` çağrısındaki `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` kaldırıldı; artık tablo sütunları LoadingColumn, FileColumn.NAME, IntColumn.PAGES, PageRangesColumn ve SelectedPagesColumn (artı SelectionTable'ın otomatik eklediği "#" indeks sütunu). Kullanılmayan `LongColumn` importu da silindi. `LongColumn`