## Rapor

### Ne bulundu
- Dosya tabloları tek bir çekirdekte toplanıyor: `pdfsam-ui-components/.../selection/multiple/SelectionTable.java` (sütunlar dışarıdan varargs ile veriliyor) ve sütun tanımları `FileColumn.java`, `LongColumn.java`, `IntColumn.java` gibi enum sınıflarında. Başlıklar `getColumnTitle()` içinde `i18n().tr(...)` ile çevriliyor.
- Tablo kullanan araçlar 4 adet: Merge (`MergeSelectionPane.java:50`), Extract (`ExtractSelectionPane.java:46`), Rotate (`RotateSelectionPane.java:49`