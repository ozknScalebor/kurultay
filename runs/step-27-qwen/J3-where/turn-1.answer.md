Seçim tablosu ile ilgili kodu arayayım.

İlk aramada net bir iz buldum. İlgili sınıfı doğrulayayım:

Sayfa sayısını okuyan sınıf bulundu; tabloya nasıl bağlandığını da hızlıca doğrulayayım:

Sayfa sayısını **`DefaultSAMBoxLoader`** sınıfı okuyor:

- `pdfsam-service\src\main\java\org\pdfsam\service\pdf\DefaultSAMBoxLoader.java:43` — `descriptor.pages(document.getNumberOfPages())` çağrısıyla, SAMBox ile açılan belgeden sayfa sayısı okunup `PdfDocumentDescriptor` üzerine yazılıyor.

Bu sınıfın tabloya bağlanma akışı:

1. Dosya seçim tablosuna eklenince bir `PdfDocumentDescriptor` oluşturulup yükleme isteği yayınlanıyor.
2. **`DefaultPdfLoadService`** (`pdfsam-service\...\pdf\DefaultPdfLoadService.java`) PDF'i `PDFParser.parse(...)` ile açıp kayıtlı `PdfLoader`'ları zincirleme çalıştırıyor; `DefaultSAMBoxLoader` bu zincirin `RequiredPdfData.DEFAULT` üyesidir.
3. Yükleme bitince descriptor'ın durumu `LOADED` yapıyor; tablo da sayfa sayısını descriptor'ın `pages()` property'sinden gösteriyor (ör. seçim tablosu satırları ve `MultipleSelectionPane`'deki "Total pages" etiketi).

Yani kısa cevap: `org.pdfsam.service.pdf.DefaultSAMBoxLoader`.