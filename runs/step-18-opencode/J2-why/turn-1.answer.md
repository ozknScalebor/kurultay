Bu tasarımdan kaynaklanan asenkron bir yükleme davranışı; akış şöyle işliyor:

1. **Sayfa sayısı başlangıçta 0.** `PdfDocumentDescriptor` oluşturulurken `pages` alanı `0` ile başlıyor (pdfsam-model\src\main\java\org\pdfsam\model\pdf\PdfDocumentDescriptor.java:54). Dosya eklenir eklenmez tablo, henüz bilinmeyen sayfa sayısını gösterir.

2. **Yükleme arka planda, tek iş parçacıklı (single-thread) kuyrukta yapılır.** Merge aracı dosya eklenince `PdfLoadRequest` yayımlar; `PdfLoadController` bunu alıp durumları `REQUESTED` yapar ve yüklemeyi **tek iş parçacıklı bir executor** üzerinde çalıştırır (pdfsam-service\src\main\java\org\pdfsam\service\pdf\PdfLoadController.java:56,79). Yani aynı anda birden fazla dosya eklediyseniz, her dosya sırayla — kendinden öncekiler bittiğinde — yüklenir; kuyrukta bekleyen dosyanın Pages sütunu bu yüzden boş kalır.

3. **Sayfa sayısı, PDF tamamen parse edildikten sonra set edilir.** `DefaultPdfLoadService.load`, dosyayı SAMBox ile baştan sona parse eder (`PDFParser.parse`, pdfsam-service\src\main\java\org\pdfsam\service\pdf\DefaultPdfLoadService.java:80). Parse bitince `DefaultSAMBoxLoader` sayfa sayısını doldurur: `descriptor.pages(document.getNumberOfPages())` (pdfsam-service\src\main\java\org\pdfsam\service\pdf\DefaultSAMBoxLoader.java:43). Büyük, karmaşık veya bozuk (lineerize edilmemiş, çok objeli) PDF'lerde bu parse işlemi uzun sürebilir.

4. **UI bu değişikliği dinliyor.** Tablodaki hücre `descriptor.pages()` observable'ına bağlıdır (örn. SelectionTableRowData.java:51); değer ancak async yükleme bitince FX Application Thread'e taşınır ve sütun o anda dolar.

Özetle: normal bir gecikmedir — dosya ağır/açılışı maliyetli ise veya aynı anda çok dosya eklendiyse belirgin şekilde uzar. Eğer sütun kalıcı olarak boş kalıyorsa, Load (yükleme durumu) sütunundaki ikona bakın: `ENCRYPTED` (şifreli, parola gerekli) veya `WITH_ERRORS` (parse hatası) durumlarında sayfa sayısı hiç dolmaz.