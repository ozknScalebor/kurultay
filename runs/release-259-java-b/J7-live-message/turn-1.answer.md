T1 – Extract aracının dosya tablosundan Size ve Last modified sütunları kaldırıldı.

Değişiklikler:
- `pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`: `MultipleSelectionPane` kurucu çağrısından `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; tablo artık yalnızca `LoadingColumn`, `FileColumn.NAME` ve `IntColumn.PAGES` sütunlarını içeriyor. Kullanılmayan `LongColumn` import'u da kaldırıldı. `LongColumn` sınıfı diğer araçlarda (merge, rotate