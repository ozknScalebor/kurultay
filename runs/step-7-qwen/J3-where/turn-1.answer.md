PDF'in seçim tablosuna eklenirken sayfa sayısının nerede okunduğunu arayayım.

Sayfa sayısı `DefaultSAMBoxLoader` içinde okunuyor. Zincirin geri kalanını (loader'ı kim çağırıyor) hızlıca doğrulayayım:

Sayfa sayısı **`DefaultSAMBoxLoader`** sınıfında okunuyor.

## Zincir

1. **Okuma:** `pdfsam-service\src\main\java\org\pdfsam\service\pdf\DefaultSAMBoxLoader.java:43`
   ```java
   descriptor.pages(document.getNumberOfPages());
   ```
   Sayfa sayısı sambox'ın `PDDocument.getNumberOfPages()` metodundan alınır ve `PdfDocumentDescriptor`'a yazılır.

2. **Çağıran servis:** `DefaultPdfLoadService.load()` (aynı paket) — dosyayı `PDFParser.parse(...)` ile açıp, `ServicesConfig.java:68`'de wired edilmiş loader listesindeki (`DefaultSAMBoxLoader`, `BookmarksLevelSAMBoxLoader`) `RequiredPdfData.DEFAULT` loader'ı çalıştırır.

3. **Tetikleme:** `PdfLoadController` yüklemeyi başlatır; tabloya eklenen her PDF için bir `PdfDocumentDescriptor` oluşturulur.

4. **Gösterim:** `SelectionTableRowData.pagesProperty()` bu değeri tablonun "Pages" kolonuna taşır (`pdfsam-ui-components`).

Yani tabloya eklenen PDF'in sayfa sayısını fiilen okuyan sınıf `DefaultSAMBoxLoader`, değeri ise sambox kütüphanesinden gelir.