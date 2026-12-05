Extract aracının dosya tablosundan hem Size hem de Last modified sütununu kaldırdım (güncellenen istek gereği ikisi birden).

Değişiklikler:
1. `pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`: Kurucudaki sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; tablo artık `LoadingColumn`, `FileColumn.NAME`, `IntColumn.PAGES` (artı tablonun kendi eklediği `IndexColumn`) ile oluşuyor. Kullanılmayan `LongColumn` import'u silindi. `L