Seçim tablosuna eklenen bir PDF dosyasının sayfa sayısı **`DefaultSAMBoxLoader`** sınıfında okunuyor.

**Dosya yolu:** `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java`

Bu sınıf, `PdfLoader<PDDocument>` arayüzünü implement eder ve `accept(PDDocument document, PdfDocumentDescriptor descriptor)` metodunda SAMBox'ın `PDDocument` nesnesi üzerinden sayfa sayısı şu satırda alınır:

```java
descriptor.pages(document.getNumberOfPages());
```

**Akış özeti:**

1. Kullanıcı bir PDF eklediğinde `SelectionTable` (`pdfsam-ui-components/.../selection/multiple/SelectionTable.java`) bir `PdfLoadRequest` olayı alır ve belgeleri `SelectionTableRowData` satırları olarak tabloya ekler.
2. Servis katmanında `DefaultSAMBoxLoader.accept(...)` yöntemi, SAMBox `PDDocument` üzerinden `getNumberOfPages()` çağrısıyla sayfa sayısını okur ve `PdfDocumentDescriptor` üzerine yazar (aynı metodda ayrıca PDF sürümü ile başlık, yazar, üretici, oluşturma tarihi gibi info dictionary meta verileri de doldurulur).
3. Okunan değer `pdfsam-model/.../pdf/PdfDocumentDescriptor.java` içinde saklanır: `pages(int newValue)` setter'ı ve `ObservableValue<Integer> pages()` getter'ı ile.
4. Seçim tablosunda bu değer `IntColumn.PAGES` sütunuyla görüntülenir; `MultipleSelectionPane` içindeki `onTableItemsChange` yöntemi de toplam sayfa sayısını `data.selectedPages` üzerinden hesaplar.

Kısacası: sayfa sayısının **okunduğu** yer `DefaultSAMBoxLoader.accept()`, **saklandığı** yer `PdfDocumentDescriptor`, **görüntülendiği** yer ise `SelectionTable` (IntColumn.PAGES) sütunudur.