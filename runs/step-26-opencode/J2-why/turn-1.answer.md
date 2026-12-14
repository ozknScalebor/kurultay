Kısa cevap: sayfa sayısı arka planda, asenkron olarak yüklendiği için. Akış şöyle işliyor:

1. **Satır hemen ekleniyor ama `pages` henüz 0.** PDF eklendiğinde tabloya satır anında düşüyor; `PdfDocumentDescriptor` içindeki `pages` alanı `0` ile başlıyor (pdfsam-model\src\main\java\org\pdfsam\model\pdf\PdfDocumentDescriptor.java:54) ve `IntColumn.PAGES.getTextValue` değeri `0` veya küçükse boş string döndürüyor (pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\IntColumn.java:49-54). Bu yüzden sütun önce boş görünüyor.

2. **Gerçek yükleme arka planda yapılıyor.** `PdfLoadRequest` eventi `PdfLoadController`'a geliyor; o da yükleme işini **tek iş parçacıklı** bir executor'a kuyrukluyor (pdfsam-service\src\main\java\org\pdfsam\service\pdf\PdfLoadController.java:56,79). UI thread'i dosya ayrıştırmayla meşgul edilmemesi için bilinçli bir tasarım.

3. **PDF'in tamamı parse edilmeden sayfa sayısı hesaplanamıyor.** `DefaultPdfLoadService.load` dosyayı SAMBox ile açıp ayrıştırıyor (`PDFParser.parse`, DefaultPdfLoadService.java:80-82). Bu işlem; dosyanın boyutuna, karmaşıklığına, şifreli olup olmamasına ve disk hızına göre zaman alıyor.

4. **Parse bitince sütun doluyor.** `DefaultSAMBoxLoader.accept` içinde `descriptor.pages(document.getNumberOfPages())` çağrısı değeri set ediyor (DefaultSAMBoxLoader.java:43); `pages` bir observable property olduğu için JavaFX tablosundaki hücre otomatik yenileniyor.

Gecikmeyi büyüten ek etkenler:
- `PdfLoadController`'daki executor tek thread'li olduğu için **dosyalar sırayla** yükleniyor; birkaç dosyayı hızlıca eklerseniz sonrakiler kuyrukta bekler.
- Yükleme tamamlanana kadar durum sütunundaki dönen yükleniyor göstergesi (REQUESTED → LOADING → LOADED) ilerlemeyi takip eder.

Yani bir hata değil, tasarım gereği asenkron yükleme; gecikme tamamen PDF'in ayrıştırılma süresine bağlı.