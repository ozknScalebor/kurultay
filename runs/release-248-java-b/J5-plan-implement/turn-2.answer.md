Rotate aracının dosya tablosundan "Last modified" sütunu kaldırıldı.

**Değişiklikler:**
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` — kurucudaki sütun varargs listesinden `LongColumn.LAST_MODIFIED` silindi; tablo artık `#`, Durum, Name, Size, Pages, Page ranges olmak üzere 6 sütun gösteriyor. `LongColumn` import'u `LongColumn.SIZE` kullanıldığı için kaldı.
2. `pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsam/tools/rotate/RotateSelectionPaneT