Seçim tablosuna eklenen bir PDF'in sayfa sayısı, **`org.pdfsam.service.pdf.DefaultSAMBoxLoader`** sınıfında okunuyor.

**Dosya:** `D:\a\_temp\run-work\pdfsam\pdfsam\pdfsam-service\src\main\java\org\pdfsam\service\pdf\DefaultSAMBoxLoader.java`

İlgili satır (43. satır):

```java
@Override
public void accept(PDDocument document, PdfDocumentDescriptor descriptor) {
    descriptor.pages(document.getNumberOfPages());
    ...
}
```

**Akış özetle şöyle işliyor:**

1. Seçim tablosuna bir PDF eklendiğinde `PdfLoadController` (aynı pakette) yüklemeyi tetikliyor.
2. `DefaultPdfLoadService.load(...)` belgeyi SAMBox'ın `PDFParser.parse(...)` çağrısıyla açıp, istenen `RequiredPdfData` türüne göre kayıtlı loader'ları zincirleme çalıştırıyor.
3. `DefaultSAMBoxLoader` (anahtarı `RequiredPdfData.DEFAULT`) bu zincirde çalışarak `document.getNumberOfPages()` ile sayfa sayısını okuyup `descriptor.pages(...)` ile `PdfDocumentDescriptor` üzerine yazıyor — seçim tablosundaki "Pages" sütunu bu değerden besleniyor.
4. Aynı metotta sayfa sayısına ek olarak PDF sürümü ve başlık/yazar/oluşturucu gibi meta veriler de descriptor'a dolduruluyor.

Sayfa sayısını bu loader'da okuduğunu doğulayan test de mevcut: `pdfsam-service\src\test\java\org\pdfsam\service\pdf\DefaultSAMBoxLoaderTest.java` (55. satırda `when(document.getNumberOfPages()).thenReturn(2)` ile mock'lanıyor).