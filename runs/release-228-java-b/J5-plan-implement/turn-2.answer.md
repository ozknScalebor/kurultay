Rotate aracının dosya tablosundan "Last modified" sütununu kaldırdım; onaylanan planın iki adımını da uyguladım.

Değişiklikler:
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` – `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanını sildim; sütun listesi artık Loading, Name, Size, Pages ve sayfa aralığı ile bitiyor. `LongColumn` import'u kaldı (SIZE hâlâ kullanılıyor). Rotate modülünde `LAST_MODIFIED` için başka kullanım kalmadığını grep il