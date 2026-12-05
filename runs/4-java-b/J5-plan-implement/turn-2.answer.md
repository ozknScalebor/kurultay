Rotate aracının dosya tablosundan "Modified" (Last modified) sütununu kaldırdım.

DEĞİŞİKLİKLER
1. pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java — kurucudaki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` öğesini çıkardım. Tablo artık Loading, Name, Size, Pages, Page ranges sütunlarını gösteriyor. `LongColumn` import'u korundu (`LongColumn.SIZE` hâlâ kullanılıyor); enum'da başka değişiklik yok.
2. pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsa