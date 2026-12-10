PDF dosyasının sayfa sayısı, seçim tablosuna eklenirken servis katmanındaki **`DefaultSAMBoxLoader`** sınıfında okunur.

**Dosya yolu:** `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java`

Bu sınıf, `PdfLoader<PDDocument>` arayüzünü implemente eder ve SAMBox'ın `PDDocument.getNumberOfPages()` çağrısıyla sayfa sayısını elde edip `PdfDocumentDescriptor` nesnesine yazar. Seçim tablosundaki satır daha sonra descriptor'ın `pages()` özelliği üzerinden bu değere erişir; yani UI katmanı yalnızca descriptor üzerinden okur, verinin kaynağı bu loader'dır.

Bu davranış, `pdfsam-service/src/test/java/org/pdfsam/service/pdf/DefaultSAMBoxLoaderTest.java` testinde doğrulanır:

```java
when(document.getNumberOfPages()).thenReturn(2);
...
new DefaultSAMBoxLoader().accept(document, descriptor);
assertEquals(2, descriptor.pages().getValue().intValue());
```

Not: Aynı paketteki `BookmarksLevelSAMBoxLoader` yalnızca yer imi (bookmark) seviyelerini yükler (`RequiredPdfData.BOOMARKS`); sayfa sayısıyla ilgisi yoktur.