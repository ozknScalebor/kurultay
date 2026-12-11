## Kısa Cevap

Seçim tablosuna eklenen PDF dosyasının sayfa sayısı **`SelectionTableRowData`** sınıfında okunuyor.

**Dosya:** `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTableRowData.java`

## Detay

`SelectionTableRowData`, satırın PDF belgesini tutan `PdfDocumentDescriptor` referansını (`private final PdfDocumentDescriptor descriptor;`) saklar ve sayfa sayısını bu deskriptör üzerinden okur:

- **Yapıcıda dinleyici kurulumu:** `descriptor.pages().addListener(v -> selectedPages.set(calculateSelectedPages()));` — belge sayfa sayısı değiştiğinde (ör. şifreli/şifresiz dosya açılışı sonrası) satırdaki `selectedPages` değeri yeniden hesaplanır. Aynı şekilde `pageSelection.addListener(...)` ile kullanıcının girdiği sayfa aralığı değiştiğinde de güncellenir.
- **Hesaplama:** Özel `calculateSelectedPages()` metodu, `pageSelection` içindeki aralıkları `descriptor.pages()` değerine göre sayar ve `selectedPages` (`SimpleIntegerProperty`) alanına yazar.
- **Aralık dönüşümü:** `toPageRangeSet()` metodu da `descriptor.pages()` değerini kullanarak seçilen aralıkları `PageRange` kümesine çevirir.

## İlgili tüketiciler

- **Görüntüleme:** Tablodaki "sayfa sayısı" sütunu `IntColumn.PAGES` ile (`pdfsam-ui-components/.../selection/multiple/IntColumn.java`) tanımlanır; araç panellerinde `AlternateMixSelectionPane` gibi sınıflarda `new IntColumn.PAGES` olarak kullanılır.
- **Toplam sayfa etiketi:** `MultipleSelectionPane.onTableItemsChange(...)` (`pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/MultipleSelectionPane.java`), tablo satırlarının `selectedPages` değerlerini toplayıp "Total pages: {0}" etiketine bağlar.
- **Kaynak veri:** Ham sayfa sayısı model katmanındaki `PdfDocumentDescriptor.pages()` özelliğinden gelir (`pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java`).

Özetle: belge yükleme sırasında model katmanında doldurulan `PdfDocumentDescriptor.pages()` değeri, tablo satırı modeli olan `SelectionTableRowData` içinde okunup `selectedPages` olarak yansıtılır ve UI'da `IntColumn.PAGES` ile gösterilir.