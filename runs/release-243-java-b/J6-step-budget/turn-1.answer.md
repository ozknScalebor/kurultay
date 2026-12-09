## Rapor

### Bulduklarım
- Tüm araçlardaki dosya tabloları tek bir altyapı üzerinden kuruluyor: `SelectionTable` + `SelectionTableColumn` arayüzü (`pdfsam-ui-components/.../selection/multiple/`). Tablo kullanan 4 araç var: merge, alternate-mix, extract, rotate (hepsi `MultipleSelectionPane`'i genişletiyor ve sütunlarını kurucuda `FileColumn.NAME` ile başlayarak listeliyor). Diğer araçlar (simple-split, split-by-bookmarks, backpages) tek dosya seçimi (`SingleSelectionPane`) kullandığından tablo