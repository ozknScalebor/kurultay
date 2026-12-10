T1 (güncellenen istekle): Extract aracının dosya tablosundan hem Size hem de Last Modified sütunu kaldırıldı.

Değişiklik:
- `pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`: yapıcıda `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; tablo artık LoadingColumn (ikon), Name, Pages sütunlarını içeriyor (`IndexColumn` SelectionTable tarafından otomatik ekleniyor). Kullanılmayan `LongColumn` importu silindi. `LongColumn` enum'unun kendisi merge/r