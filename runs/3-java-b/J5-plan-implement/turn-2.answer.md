Rotate aracının dosya tablosundan "Last modified" (Modified) sütununu kaldırdım.

Yapılan değişiklikler:
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java`: Kurucudaki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanı (ve sonda kalan virgül) silindi. Kalan sütun sırası: `LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, PageRangesColumn`. `LongColumn.SIZE` kullanımda kaldığı için `LongColumn` import'u korundu.
2. `pdfsam-tool