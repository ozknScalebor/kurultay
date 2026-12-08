Extract aracının dosya tablosundan önce Size, ardından gelen talep güncellemesiyle birlikte Last modified sütunu da kaldırıldı.

Değişiklikler:
- `pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`: Tablo artık yalnızca `LoadingColumn`, `FileColumn.NAME` ve `IntColumn.PAGES` sütunlarıyla kuruluyor (`LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı); bu modülde artık hiçbir yerde kullanılmayan `LongColumn` import'u da silindi. Diğer araçlara ait