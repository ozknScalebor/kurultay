Rotate aracının dosya seçim tablosundan "Modified" (Last modified) sütunu kaldırıldı.

Değişiklikler:
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` — `MultipleSelectionPane` super çağrısından `LongColumn.LAST_MODIFIED` bağımsız değişkeni ve sondaki virgül silindi. `LongColumn` import'u korundu (`LongColumn.SIZE` hâlâ kullanılıyor). `module-info.java` ve POM değişmedi: `org.pdfsam.i18n` modülde zaten `requires` edilmiş durumda, hiçbir bağımlılık ek