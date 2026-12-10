Rotate aracının dosya tablosundan "Last modified" sütunu kaldırıldı.

**Yapılan değişiklik:**
- `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` dosyasında, constructor'daki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanı kaldırıldı (satır 52).

**Değişiklik öncesi:**
```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set