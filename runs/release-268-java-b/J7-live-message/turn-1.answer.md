T1 – Extract aracının dosya tablosundan "Size" ve "Last modified" sütunları kaldırıldı.

Yapılan değişiklikler:
- `pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`: `MultipleSelectionPane` super çağrısından `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; sütun listesi artık `LoadingColumn`, `FileColumn.NAME`, `IntColumn.PAGES`. Kullanılmayan `LongColumn` import'u da temizlendi. (Extract modülünde `LongColumn`/`Size`/`Modified` ile ilgili ba