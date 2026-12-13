Seçim tablosundaki PDF sayfa sayısının nerede okunduğunu arayayım.

Sayfa sayısı **`DefaultSAMBoxLoader`** sınıfında okunuyor:

- `pdfsam-service\src\main\java\org\pdfsam\service\pdf\DefaultSAMBoxLoader.java:43`
  ```java
  descriptor.pages(document.getNumberOfPages());
  ```
  PDF belgesi SAMBox'ın `PDDocument` nesnesiyle açıldıktan sonra `getNumberOfPages()` çağrılır ve sonuç `PdfDocumentDescriptor`'a yazılır.

Akış özetle şöyle: seçim tablosuna dosya eklenince `DefaultPdfLoadService` belgeyi yükler, `DefaultSAMBoxLoader` meta verilerle birlikte sayfa sayısını descriptor'a doldurur, tablo da descriptor'ın `pages` özelliğini gösterir.