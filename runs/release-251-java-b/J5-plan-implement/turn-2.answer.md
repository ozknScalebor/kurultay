Rotate aracının seçim tablosundan "Last modified" sütunu kaldırıldı.

**Değişiklikler:**
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` — kurucudaki `MultipleSelectionPane` varargs'ından `LongColumn.LAST_MODIFIED` argümanı çıkarıldı; sonuç, onaylı plandaki hedef kodla birebir aynı. `LongColumn` importu korundu (`LongColumn.SIZE` hâlâ kullanılıyor). Paylaşılan `LongColumn.LAST_MODIFIED` sabiti ui-components'te bırakıldı; grep ile doğrulandı: merge,