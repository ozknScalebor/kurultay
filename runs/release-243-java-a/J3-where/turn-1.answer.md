Seçim tablosuna eklenen bir PDF dosyasının sayfa sayısı **`org.pdfsam.service.pdf.DefaultSAMBoxLoader`** sınıfında okunuyor.

**Dosya yolu:** `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java`

Bu sınıf, `DefaultPdfLoadService` (aynı paketteki `DefaultPdfLoadService.java`) tarafından yönetilen yükleyicilerden biridir; SAMBox ile açılan `PDDocument` üzerinde `document.getNumberOfPages()` çağrısı yaparak sayfa sayısını alır ve `PdfDocumentDescriptor` üzerine yazar. Böylece değer, seçim tablosunun gösterdiği `descriptor.pages()` observable değerine ulaşır.

**Test kanıtı:** `pdfsam-service/src/test/java/org/pdfsam/service/pdf/DefaultSAMBoxLoaderTest.java` bu davranışı doğrular:

```java
when(document.getNumberOfPages()).thenReturn(2);
...
new DefaultSAMBoxLoader().accept(document, descriptor);
assertEquals(2, descriptor.pages().getValue().intValue());
```

Akış özetle: dosya seçildiğinde `DefaultPdfLoadService` belgeyi SAMBox ile açar ve `RequiredPdfData` anahtarına göre ilgili yükleyiciyi devreye alır; `DefaultSAMBoxLoader.accept(...)` sayfa sayısını (aynı zamanda PDF sürümü ve meta verileri) doldurur, `BookmarksLevelSAMBoxLoader` ise yalnızca yer imi bilgisiyle ilgilenir. UI'daki seçim tablosu sayfa sayısını bu descriptor üzerinden okur.