Rotate aracının dosya seçim tablosundan **Last modified** sütunu kaldırıldı.

**Yapılan değişiklikler**
- `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java`
  - `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanı çıkarıldı; son sütun artık `PageRangesColumn`.
  - `LongColumn` importu, `LongColumn.SIZE` kullanılmaya devam ettiği için korundu.
- `pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsam/tools/rotate/RotateSelectionPaneTest.java`
  - `noL