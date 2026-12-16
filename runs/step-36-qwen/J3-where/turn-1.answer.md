Seçim tablosu (selection table) ile ilgili sınıfları arayayım.

Sayfa sayısını PDF dosyasından okuyan sınıf **`DefaultSAMBoxLoader`** (pdfsam-service modülü, `org.pdfsam.service.pdf.DefaultSAMBoxLoader`). Tabloya dosya eklendiğinde zincir şöyle işliyor:

1. **`SelectionTable`** (pdfsam-ui-components, `org.pdfsam.ui.components.selection.multiple.SelectionTable`) — `PdfLoadRequest` olayını alıp satır oluşturur (`SelectionTableRowData`) ve yükleme olayını yayınlar (`SelectionTable.java:539-553` ve `669-686`).
2. **`PdfLoadController`** (pdfsam-service) — bu isteği yakalayıp gerçek PDF yüklemesini tetikler (`PdfLoadController.java:76`).
3. **`DefaultSAMBoxLoader.accept(...)`** — belgeyi SAMBox (`org.sejda.sambox.pdmodel.PDDocument`) ile açar ve sayfa sayısını okur:

```java
descriptor.pages(document.getNumberOfPages());
```

(`DefaultSAMBoxLoader.java:43`) — yani `PDDocument.getNumberOfPages()` çağrısı yapılır.

Okunan değer `PdfDocumentDescriptor` içindeki `pages` observable property'sinde saklanır (`PdfDocumentDescriptor.java:54,97-106`) ve tablodaki sayfa sütunu **`IntColumn`** bu property'yi izleyerek gösterir (`IntColumn.java:45`: `return data.descriptor().pages();`).