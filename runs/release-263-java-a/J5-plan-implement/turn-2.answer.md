## Yapılan değişiklik

**`pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java`**
- Kurucudaki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanı çıkarıldı. Rotate seçim tablosu artık 6 sütun içeriyor: Index (`#`), Loading, Name, Size, Pages, Page ranges.
- `LongColumn` import'u korundu (`LongColumn.SIZE` hâlâ kullanılıyor); kullanılmayan import/member oluşmadı.

**`pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsam/tools/rotate/RotateSelectionPane