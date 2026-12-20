Plan hazır. Değişiklik tek bir dosyada toplanıyor; başka hiçbir yerde rotate'e özgü bir referans yok.

## Plan: Rotate aracının dosya tablosundan "Last modified" sütununu kaldırma

**1. Tek dosyalık değişiklik — `RotateSelectionPane`**
`pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java`
- Satır 52: Kurucudaki sütun listesinden `LongColumn.LAST_MODIFIED` öğesini sil (liste `... new PageRangesColumn(...)` ile bitecek).
- Satır 25: Kullanılmayacak olan `import org.pdfsam.ui.components.selection.multiple.LongColumn;` satırını da sil.

**2. Dokunulacak hiçbir şey yok**
- `LongColumn.LAST_MODIFIED` (pdfsam-ui-components) tanımı kalacak; merge, extract ve alternate-mix araçları hâlâ kullanıyor.
- "Modified" i18n girdileri kalacak (diğer araçlar + enum kendisi kullanıyor).
- `RotateSelectionPaneTest` sütunlara hiçbir iddia koymuyor, test değişikliği gerekmez.
- Diğer sütunlar (`LoadingColumn`, `FileColumn.NAME`, `LongColumn.SIZE`, `IntColumn.PAGES`, `PageRangesColumn`) aynen kalacak.

**3. Doğrulama**
- `mvn -pl pdfsam-tools/pdfsam-rotate -am test` ile rotate modülünü derleyip test et.

Uygulamamı ister misin?