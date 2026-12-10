Seçim tablosuna (`SelectionTable`) eklenen bir PDF dosyasının sayfa sayısı **`PdfDocumentDescriptor`** sınıfında okunur.

Bu sınıf **`pdfsam-model`** modülünde, muhtemelen şu dosya yolunda tanımlıdır:
- `pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java`

**Nasıl çalışır:**
`pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTable.java` içinde dosya eklendiğinde (örneğin `restoreStateFrom` metodunda veya sürükle-bırak ile ekleme sırasında) şu satırlar çalışır:

```java
PdfDocumentDescriptor descriptor = PdfDocumentDescriptor.newDescriptor(new File(f), ...);
// veya
PdfDocumentDescriptor ret = PdfDocumentDescriptor.newDescriptorNoPassword(file.toFile());
```

`PdfDocumentDescriptor` sınıfı, PDF dosyasını PDFBox kütüphanesi ile yüklerken (`PDDocument` nesnesi üzerinden) sayfa sayısını (`getNumberOfPages()`) okur ve bu bilgiyi descriptor içinde saklar. Daha sonra `SelectionTableRowData` üzerinden bu sayfa sayısına erişilerek tabloda gösterilir.