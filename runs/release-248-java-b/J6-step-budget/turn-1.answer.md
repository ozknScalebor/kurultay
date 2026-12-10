## Rapor (T1 – Araç dosya tablolarına Folder sütunu)

### Ne buldum
- "Dosya tablosu" olan araçlar **merge, alternate-mix, extract, rotate**; dördü de `pdfsam-ui-components` içindeki ortak `SelectionTable`/`MultipleSelectionPane` bileşenini kullanıyor ve sütunlarını kendi kurucusunda listeliyor (ör. `MergeSelectionPane.java:50`, `RotateSelectionPane.java:49`). Sütun tipleri enum'larda tanımlı: `FileColumn`, `IntColumn`, `LongColumn` (`pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/s