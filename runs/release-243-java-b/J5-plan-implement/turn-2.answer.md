Rotate aracının dosya tablosundan "Last modified" sütunu kaldırıldı.

**Yapılan değişiklikler:**
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` — kurucudaki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanı silindi. Rotate tablosunun sütunları artık: Loading, Name, Size, Pages, Page ranges (+tablonun kendisinin eklediği Index). `LongColumn.SIZE` kullanılmaya devam ettiği için `LongColumn` import'u kaldı; başka ölü kod oluşmadı — `LongCol