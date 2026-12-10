Merge aracının dosya tablosundan Size ve Last modified sütunlarını kaldırdım.

Değişiklikler:
- `pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java`: `MultipleSelectionPane` süper kurucusuna iletilen sütunlardan `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; artık sütunlar Loading, Name, Pages, Page ranges, Selected pages (artı tablonun kendi `#` indeks sütunu). Artık kullanılmayan `LongColumn` import'u da silindi. `LongColumn` enum'ının kendisi ui