Merge aracındaki dosya tablosundan Size ve Last modified sütunları kaldırıldı.

Değişiklik:
- `pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java`: tablo kurucusundan `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; artık tablo Loading, Name, Pages, Page ranges ve Selected pages sütunlarını (ve SelectionTable'ın her zaman eklediği '#' index sütununu) gösteriyor. Kullanılmayan `LongColumn` importu da silindi. `LongColumn` başka araçlar (alternate-mix,