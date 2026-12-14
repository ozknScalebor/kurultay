Seçim tablosu (selection table) ile ilgili sınıfları arayayım.

Sayfa sayısının okunduğu yer büyük olasılıkla `DefaultSAMBoxLoader`. Akışı doğrulamak için bu sınıfa ve çağrıldığı yere bakayım.

Şimdi bu yükleyicinin seçim tablosuna nasıl bağlandığını izleyeyim.

Tabloda sayfa sayısını gösteren sütunu da doğrulayayım.

Sayfa sayısı **`DefaultSAMBoxLoader`** sınıfında okunuyor: `pdfsam-service\src\main\java\org\pdfsam\service\pdf\DefaultSAMBoxLoader.java:43`

Akış şöyle işliyor:

1. **Okuma:** Bir PDF seçim tablosuna eklenince `DefaultPdfLoadService` (`pdfsam-service`) belgeyi SAMBox ile açar ve kayıtlı loader'ları çalıştırır. `DefaultSAMBoxLoader.accept()` içinde `descriptor.pages(document.getNumberOfPages())` çağrısıyla sayfa sayısı `PdfDocumentDescriptor`'ın `pages` property'sine yazılır (loader kaydı: `pdfsam-gui\src\main\java\org\pdfsam\gui\configuration\ServicesConfig.java:68`).
2. **Görüntüleme:** Tablodaki "Pages" sütunu olan `IntColumn.PAGES` (`pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\IntColumn.java:45`) hücre değerini doğrudan `data.descriptor().pages()` özelliğine bağlar; `SelectionTable` satır verisi descriptor'a işaret ettiği için property güncellenince sütun otomatik tazelenir.

Yani asıl "okuma" işlemi `DefaultSAMBoxLoader`'da (SAMBox `PDDocument.getNumberOfPages()`), tablo tarafı ise bu değeri `IntColumn` üzerinden only gözlemler.