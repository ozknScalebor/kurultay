## Rapor (T1 – Folder sütunu)

### Ne buldum
- Tüm araçların "dosya tabloları" aslında tek bir bileşende toplanmış: `pdfsam-ui-components/.../selection/multiple/SelectionTable.java`. Sütunlar `SelectionTableColumn<T>` arayüzünü uygulayan enum'lardır (`FileColumn`, `LongColumn`, `IntColumn` vb.).
- Bu tabloyu kullanan araç panelleri (hepsi `MultipleSelectionPane`'i genişletir ve `FileColumn.NAME` sütununuiletir):
  - `pdfsam-tools/pdfsam-merge/.../MergeSelectionPane.java:50`
  - `pdfsam-tools/pdf