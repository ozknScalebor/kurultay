Dosya tablosu `MergeSelectionPane.java` içinde tanımlı. `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` sütunlarını ve artık kullanılmayacak `LongColumn` import'unu kaldırıyorum:

Çok satırlı eşleşme olmadı (muhtemelen satır sonu farkı). Tek satırlık düzenlemelerle deniyorum:

Şimdi artık kullanılmayan `LongColumn` import'unu kaldırıyorum:

Edit aracı satır sonu içeren eşleşmede takılıyor; import satırını Python ile (binary modda, kodlama ve satır sonlarını koruyarak) siliyorum:

`LongColumn` tamamen temizlendi. İlgili test dosyasında bu sütunlara dair bir beklenti var mı kontrol ediyorum:

Tamamlandı. Merge aracındaki dosya tablosundan **Size** ve **Last modified** sütunlarını kaldırdım:

**`pdfsam-tools\pdfsam-merge\src\main\java\org\pdfsam\tools\merge\MergeSelectionPane.java`**

1. Tablo tanımından `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` kaldırıldı:
   ```java
   super(ownerModule, true, true, new LoadingColumn(ownerModule), FileColumn.NAME,
           IntColumn.PAGES, new PageRangesColumn(
                   i18n().tr("Double click to set pages you want to merge (ex: 2 or 5-23 or 2,5-7,12-)")),
           new SelectedPagesColumn());
   ```
2. Artık kullanılmayan `import org.pdfsam.ui.components.selection.multiple.LongColumn;` satırı silindi.

Kontroller:
- Dosyada `LongColumn` referansı kalmadı; CRLF satır sonları ve kodlama korundu.
- `MergeSelectionPaneTest` bu sütunlara dair bir doğrulama içermiyordu, test tarafında değişiklik gerekmedi.

Tabloda artık yalnızca: yükleme göstergesi, **dosya adı**, **sayfa sayısı**, **sayfa aralıkları** ve **seçili sayfalar** sütunları var.