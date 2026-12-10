Merge aracındaki dosya tablosundan Size ve Last modified sütunlarını kaldırdım.

Değişiklikler:
- `pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java`: Kurucudaki sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; artık kullanılmayan `LongColumn` import'u da silindi. Tabloda kalan sütunlar: Loading, Name, Pages, Page ranges, Selected pages (artı `SelectionTable`'ın kendisinin eklediği Index sütunu).
- `pdfsam-tools/pdfsam-merge/src/te