Onaylanan plana göre rotate aracının dosya seçim tablosundan "Modified" (Last modified) sütunu kaldırıldı.

Değişiklikler:
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` — kurucudaki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` çıkarıldı; kalan sütunlar: LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, PageRangesColumn. `LongColumn` import'u korundu çünkü `LongColumn.SIZE` hâlâ kullanılıyor. `LongColumn.java` ve `LongColumnT