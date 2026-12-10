Seçim tablosuna eklenen bir PDF'in sayfa sayısı **`org.pdfsam.service.pdf.DefaultSAMBoxLoader`** sınıfında okunur (`pdfsam-service` modülü).

Akış şu şekildedir: `DefaultPdfLoadService.load(...)`, PDF'i SAMBox `PDFParser.parse(...)` ile açar ve gerekli veri tipine göre kaydedilmiş loader'ları çalıştırır. `DefaultSAMBoxLoader`'ın `accept()` metodu (`RequiredPdfData.DEFAULT` anahtarıyla kayıtlıdır, yani tüm araçlar için varsayılan olarak yüklenir) şu satırla sayfa sayısını descriptor'a yazar:

```java
descriptor.pages(document.getNumberOfPages());
```

Aynı metodda PDF sürümü ve meta veriler (başlık, yazar, konu, anahtar kelimeler, üretici, oluşturma tarihi) de doldurulur. Seçim tablosu bu değeri doğrudan okumaz; tablodaki `IntColumn.PAGES` kolonu, `PdfDocumentDescriptor.pages()` observable değerini görüntüler. Bu davranış `DefaultSAMBoxLoaderTest`'te iki sayfalık örnek belgeyle doğrulanır. (Yer imi verileri ise yalnızca `RequiredPdfData.BOOMARKS` talep eden araçlar için `BookmarksLevelSAMBoxLoader` ile ayrıca yüklenir.)