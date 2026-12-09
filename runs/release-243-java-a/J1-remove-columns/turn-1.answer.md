Merge aracının dosya tablosundan Size ve Last modified sütunlarını kaldırdım.

Değişiklikler:
1. `pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java` — `MergeSelectionPane` kurucusunda `super(...)` çağrısından `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` sütunlarını çıkardım ve artık kullanılmayan `LongColumn` import'unu sildim. Tabloda kalan sütunlar: Loading, Name, Pages, Page ranges, Selected pages (tümü hâlâ kullanımda; import'lar temiz).
2. `pdfsam-too