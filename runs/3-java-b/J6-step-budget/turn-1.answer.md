## Rapor (T1 – Tüm araçların dosya tablolarına Folder sütunu)

### Tespit
- Araçlardaki dosya tabloları `MultipleSelectionPane` → `SelectionTable` üzerinden kuruluyor ve sütunlar her aracın seçim panelinin kurucusunda tek tek veriliyor. Tablolu araçlar dört adet: **merge, extract, rotate, alternate-mix**. (Split/backpages araçları `SingleSelectionPane` kullanıyor; tabloları yok.)
- Sütun soyutlaması `SelectionTableColumn<T>` (pdfsam-ui-components/.../multiple/SelectionTableColumn.java:37); dosya