## Kısa cevap

Tablo satırı düzeyinde sayfa sayısı **`SelectionTableRowData`** sınıfında okunur; bu sınıfın `selectedPages` özelliği, sayfa sayısını asıl tutan **`PdfDocumentDescriptor.pages()`** observable property'sine bağlıdır. Dosyadan sayfa sayısının fiilen okunup descriptor'a yazılması ise servis katmanında (`pdfsam-service` modülü) gerçekleşir.

## Detay

1. **`SelectionTableRowData`** — `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTableRowData.java`
   Tablodaki her satır bir `PdfDocumentDescriptor`'ı sarar ve `selectedPages` adlı `IntegerProperty` üzerinden sayfa sayısını descriptor'ın `pages()` değerine göre hesaplar. Bunu `SelectionTableRowDataTest` doğrular (`pdfsam-ui-components/src/test/java/org/pdfsam/ui/components/selection/multiple/SelectionTableRowDataTest.java`):
   - `selectedPagesNoRange`: `descriptor.pages(15)` → `victim.selectedPages.get() == 15`
   - `selectedPagesRanges`: `pageSelection.set("2-5,10,13-")` → seçili sayfa sayısı 8 olarak hesaplanır.

2. **`PdfDocumentDescriptor`** — `pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java`
   Sayfa sayısının model katmanındaki sahibidir: `pages(int newValue)` ile güncellenir, `ObservableValue<Integer> pages()` ile yayınlanır; yükleme durumu da `PdfDescriptorLoadingStatus` üzerinden (`loadingStatus()`) takip edilir.

3. **`SelectionTable`** — `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTable.java`
   `onLoadDocumentsRequest(PdfLoadRequest)` içinde her descriptor için `SelectionTableRowData` oluşturur; sayfa sayısı `IntColumn.PAGES` sütununda gösterilir, yükleme durumu ise `LoadingColumn` ile izlenir.

4. **Fiili okuma (servis katmanı)** — PDF dosyasının kendisinden sayfa sayısının çıkarılması `pdfsam-service` modülündeki belge yükleme servisinde yapılır (proje notlarında `pdfsam-service` sorumluluğu "PDF loading, tasks, news" olarak geçer; bkz. `flows/03-pdf-selection-and-document-loading.md`). Servis Sejda/SAMBox ile belgeyi işleyip `PdfDocumentDescriptor.pages(int)` çağırır; sonuçlar EventStudio olay yolu üzerinden tabloya ulaşır.

**Özet:** Tabloya eklenen PDF'in sayfa sayısı UI'da `SelectionTableRowData.selectedPages` ile okunur; değer `PdfDocumentDescriptor`'da tutulur ve servis katmanında doldurulur.