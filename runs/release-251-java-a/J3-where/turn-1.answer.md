Seçim tablosuna eklenen bir PDF dosyasının sayfa sayısı, satır modeli olan **`SelectionTableRowData`** sınıfında okunuyor.

**Dosya:** `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTableRowData.java`

Bu sınıf, tabloya eklenen her PDF için bir `PdfDocumentDescriptor` nesnesi tutuyor (`private final PdfDocumentDescriptor descriptor;`). Toplam sayfa sayısının asıl kaynağı, `pdfsam-model` modülündeki `org.pdfsam.model.pdf.PdfDocumentDescriptor` sınıfının `pages()` observable property'sidir.

Kurucu metodda hem sayfa seçimi girişine hem de descriptor'ın sayfa sayısına dinleyici bağlanıyor:

```java
public SelectionTableRowData(PdfDocumentDescriptor descriptor) {
    this.descriptor = descriptor;
    pageSelection.addListener(v -> selectedPages.set(calculateSelectedPages()));
    descriptor.pages().addListener(v -> selectedPages.set(calculateSelectedPages()));
}
```

Akış şu şekilde işliyor:

1. Kullanıcı tabloya dosya eklediğinde `SelectionTable` bir `SelectionTableRowData` oluşturuyor ve `PdfLoadRequest` event'ini yayınlayarak descriptor'ın yüklenmesini tetikliyor.
2. PDF yüklendikten sonra sayfa sayısı `PdfDocumentDescriptor.pages()` property'sine yazılıyor.
3. `SelectionTableRowData` bu değişikliği dinleyip `calculateSelectedPages()` metoduyla `selectedPages` (`SimpleIntegerProperty`) değerini güncelliyor: sayfa seçimi boşsa tüm belgenin sayfa sayısı (`descriptor.pages().get()`) kullanılıyor, bir aralık verilmişse `ConversionUtils.toPageRanges(...)` ile seçili sayfalar sayılıyor.

Özetle: sayfa sayısının **okunması/kullanılması** `SelectionTableRowData` sınıfında gerçekleşirken, sayfa sayısının **tutulması/kaynaklanması** `pdfsam-model` modülündeki `PdfDocumentDescriptor` sınıfındadır.