Sayfa sayısını gerçekten okuyan sınıf **`DefaultSAMBoxLoader`**'dır: `pdfsam-service\src\main\java\org\pdfsam\service\pdf\DefaultSAMBoxLoader.java`

İşleyiş şöyle:

1. **Ekleme:** Dosya seçim tablosuna eklendiğinde `SelectionTable` (`pdfsam-ui-components\...\selection\multiple\SelectionTable.java`) bir `PdfDocumentDescriptor` oluşturur ve `PdfLoadRequestEvent` yayınlar (~674. satır civarı).
2. **Yükleme:** `DefaultPdfLoadService` (pdfsam-service) bu isteği alır, PDF'i SAMBox ile ayrıştırır (`PDFParser.parse(...)`) ve kayıtlı `PdfLoader` zincirini çalıştırır.
3. **Sayfa sayısının okunduğu yer:** `DefaultSAMBoxLoader.accept(...)` içinde:
   ```java
   descriptor.pages(document.getNumberOfPages());
   ```
   Buradaki `getNumberOfPages()` SAMBox kütüphanesinin (`org.sejda.sambox.pdmodel.PDDocument`) metodu.
4. **Tabloda gösterim:** Okunan değer `PdfDocumentDescriptor.pages()` observable'ına yazılır; seçim tablosundaki "Sayfalar" sütunu (`IntColumn`) bu değere bağlanır ve satırdaki `SelectionTableRowData` bunu dinler.

Yani kısaca: **okuma `DefaultSAMBoxLoader`'da yapılıyor** (SAMBox üzerinden), değer ise `PdfDocumentDescriptor` üzerinde tutulup tabloya oradan yansıyor.