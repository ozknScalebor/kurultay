Rotate aracının dosya seçim tablosundan "Last modified" sütunu kaldırıldı.

Değişiklikler:
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` — kurucudaki sütun listesinden `LongColumn.LAST_MODIFIED` argümanı çıkarıldı. Bu, davranışın getirildiği tek nokta (sütun listesini SelectionTable'a aktaran yer). `LongColumn` importu kaldırılmadı çünkü `LongColumn.SIZE` hâlâ kullanılıyor.
2. `pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsam/tools/rotate/Rotat