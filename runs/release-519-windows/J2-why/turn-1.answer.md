Bunun nedeni sayfa sayısının dosyayı eklediğiniz anda okunmaması, arka planda asenkron olarak hesaplanması. Akış şöyle:

1. **Satır hemen eklenir, ama `pages` başlangıçta 0.** `PdfDocumentDescriptor` içindeki `pages` alanı `0` ile başlar (pdfsam-model\src\main\java\org\pdfsam\model\pdf\PdfDocumentDescriptor.java:54). Merge tablosundaki Pages sütunu (`IntColumn.PAGES`) doğrudan `descriptor().pages()` değerine bağlanır ve değer `<= 0` iken hücreyi boş gösterir (pdfsam-ui-components\...\selection\multiple\IntColumn.java:44-53).

2. **Yükleme arka planda, tek thread'lik bir kuyrukta yapılır.** Dosya eklendiğinde `PdfLoadRequest` eventi yayınlanır; `PdfLoadController` bunu `Executors.newSingleThreadExecutor()` ile oluşturulmuş tek iş parçacıklı bir executor'a kuyruğa alır (pdfsam-service\src\main\java\org\pdfsam\service\pdf\PdfLoadController.java:56, 76-80). UI bu sırada bloklanmaz.

3. **Sayfa sayısı ancak PDF parse edilince doluyor.** `DefaultPdfLoadService`, dosyayı SAMBox ile (`PDFParser.parse`) açar; bu da dosyanın xref/trailer vb. yapısının okunması demektir. Daha sonra `DefaultSAMBoxLoader.accept` içinde `descriptor.pages(document.getNumberOfPages())` çağrılır (pdfsam-service\...\pdf\DefaultSAMBoxLoader.java:43), bu da observable'a değişiklik event'i firing eder ve sütun dolarr.

Yani boşluk süresi = PDF'in arka planda parse edilme süresi. Uzun görünmesinin tipik sebepleri:

- **Çok dosya eklemek:** executor tek thread'li olduğu için dosyalar sırayla işlenir; sırada bekleyenlerin Pages'i daha geç dolar.
- **Büyük/yoğun PDF'ler** veya yavaş disk/ağ sürücüsündeki dosyalar parse uzun sürer.
- Şifreli dosyalarda durum farklı işlenir (ENCRYPTED statüsü, şifre popup'ı).

Tasarım gereği böyle: arayüz donmadan kalıyor, bekleme sırasında LoadingColumn'da yükleme göstergesi görünüyor.