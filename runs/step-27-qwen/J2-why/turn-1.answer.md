Merge aracındaki Pages sütununun nasıl doldurulduğuna bakıp nedenini açıklayacağım. Önce ilgili kodu bulayım.

Merge bileşeninin yerini geniş bir aramayla bulayım.

MergeSelectionPane'i okuyayım — Pages sütunu burada olmalı.

Pages sütunu `IntColumn.PAGES` ile kurulmuş. Bu sütunun değerini hangi olayın doldurduğunu bulayım.

Şimdi descriptor'ın pages değerini aslında kimin, nasıl doldurduğunu bulayım.

Mechanism is becoming clear. Let me also check how the IntColumn and LoadingColumn are displayed.

Son olarak dosya eklendiğinde yükleme isteğinin nereden gönderildiğini doğrulayayım.

Nedenini buldum; kod akışı şu şekilde:

## Pages sütununun geç dolmasının nedeni

Sayfa sayısı dosyadan "anında" okunan bir alan değil; dosya arka planda **tam olarak ayrıştırıldıktan (parse) sonra** hesaplanıyor. Akış:

1. **Satır boş başlıyor.** PDF eklendiğinde satır modeli olan `PdfDocumentDescriptor` oluşturuluyor ve `pages` alanı **0** ile başlıyor (`pdfsam-model\...\PdfDocumentDescriptor.java`: `new ObservableAtomicReference<>(0)`). Merge tablosundaki Pages sütunu (`IntColumn.PAGES`) doğrudan bu değere bağlı; değer 0'ken hücre bilinçli olarak boş gösteriliyor (`IntColumn.java` → `getTextValue`, `item > 0` değilse `StringUtils.EMPTY`).

2. **Yükleme arka planda, tek bir iş parçacığında kuyruğa giriyor.** Dosya ekleme bir `PdfLoadRequest` olayı yayımlıyor; `PdfLoadController` bunu `Executors.newSingleThreadExecutor()` ile oluşturulmuş **tek iş parçacıklı** bir executor'a koyuyor (`pdfsam-service\...\PdfLoadController.java`).

3. **Sayfa sayısı ancak tam parse sonrası yazılıyor.** `DefaultPdfLoadService.load`, her belgeyi sırayla SAMBox `PDFParser.parse(...)` ile açıyor; ardından `DefaultSAMBoxLoader.accept` içinde `descriptor.pages(document.getNumberOfPages())` çağrılıp değer set ediliyor ve durum FX thread'inde `LOADED`'e taşınıyor (`pdfsam-service\...\DefaultPdfLoadService.java`, `DefaultSAMBoxLoader.java:43`). Pages sütunu da bu anda doluyor. (Bu sırada satır başındaki LoadingColumn'da dönen gösterge görünür.)

## Gecikmeyi uzatan faktörler

- **Tek iş parçacığı + sıralı işleme:** Aynı anda birden çok dosya eklediyseniz ya da başka bir yükleme devam ediyorsa, her dosya sıradaki işin bitmesini bekler; sondaki dosyaların Pages'i en geç dolan olur.
- **Büyük/karmaşık PDF'ler:** Sayfa sayısı dosyanın başında hazır bir alan değil; PDF sayfa ağacının ayrıştırılması gerekir. Çok sayfalı, büyük xref tablolu veya hasarlı dosyalarda parse yavaşlar.
- **Yavaş disk/ağ paylaşımı:** Dosya okuma süresi doğrudan etki eder.
- **Şifreli dosyalar:** Parola gerektiğinde durum `ENCRYPTED` olur; parola girilip dosya yüklenene kadar sütun boş kalır.

Kısacası bu bir hata değil, tasarım gereği asenkron yükleme: PDF tamamen ayrıştırılana kadar sütun boş kalıyor, ayrıştırma bitince doluyor. Gecikme yaşıyorsanız genellikle büyük dosya, çok sayıda dosya veya yavaş disk söz konusudur.