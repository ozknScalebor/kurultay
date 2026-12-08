**`DefaultSAMBoxLoader`** sınıfı.

PDF dosyası seçim tablosuna eklendiğinde sayfa sayısı `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java` sınıfının `accept(PDDocument document, PdfDocumentDescriptor descriptor)` metodu içinde okunur:

```java
descriptor.pages(document.getNumberOfPages());
descriptor.setVersion(getVersion(document.getVersion()));
```

Bu sınıf `PdfLoader<PDDocument>` arayüzünü uygular ve `key()` metodu `RequiredPdfData.DEFAULT` döndürür — yani varsayılan metadata yüklemesi (başlık, yazar, konu, anahtar kelimeler, üretici, oluşturma tarihi) ile birlikte sayfa sayısını da descriptor'a yazar.

**Akış şu şekildedir:**

1. `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultPdfLoadService.java` içindeki `load(...)` metodu, `RequiredPdfData` anahtarlarına göre loader'ları bir `BiConsumer` zinciri halinde birleştirir (`consumers` map'i, yapıcıda `loaders.forEach(l -> consumers.put(l.key(), l))` ile doldurulur).
2. Belge `PDFParser.parse(...)` ile açıldıktan sonra consumer zinciri çalıştırılır ve `DefaultSAMBoxLoader.accept(...)` çağrılarak sayfa sayısı descriptor'a yazılır.
3. Okunan değer `pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java` sınıfındaki `pages()` metodunun döndürdüğü `ObservableValue<Integer>` üzerinden seçim tablosu gibi UI bileşenlerine gözlemlenebilir şekilde sunulur.

Aynı dosyada sayfa sayısı okuma davranışını doğrulayan test de mevcuttur: `pdfsam-service/src/test/java/org/pdfsam/service/pdf/DefaultSAMBoxLoaderTest.java` içinde `when(document.getNumberOfPages()).thenReturn(2)` mock'lanır ve `assertEquals(2, descriptor.pages().getValue().intValue())` ile doğrulanır.