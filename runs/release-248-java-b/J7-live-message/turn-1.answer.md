Extract aracının dosya tablosundan "Size" ve "Last modified" sütunları kaldırıldı.

**Yapılan değişiklikler:**

1. **ExtractSelectionPane.java** (pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/):
   - Constructor'dan `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` kaldırıldı
   - Kullanılmayan `LongColumn` import'u silindi
   - Tablo artık 4 sütun içeriyor: Index (#), Loading, Name, Pages

2. **ExtractSelectionPaneTest.java** (pdfsam-tools/pdfsam-extract/src/test/java/org/pdf