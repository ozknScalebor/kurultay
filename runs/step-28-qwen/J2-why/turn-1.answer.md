Merge aracındaki "Pages" sütununun nasıl doldurulduğunu kodda inceliyorum.

Şimdi PDF'in nasıl yüklendiğini (hangi iş parçacığında (thread)) ve tablonun bu değere nasıl bağlandığını buluyorum.

Nedeni buldum; akış şöyle işliyor:

## "Pages" sütunu neden boş kalıyor?

**Sayfa sayısı dosyanın içinden okunmak zorunda.** Dosya tabloya eklendiği anda satır hemen oluşur ama `PdfDocumentDescriptor` içindeki `pages` değeri **0 ile** başlar (`pdfsam-model\...\PdfDocumentDescriptor.java:52`) ve `IntColumn.PAGES` 0'ı boş string olarak gösterir (`pdfsam-ui-components\...\IntColumn.java:52-56` — `item > 0` değilse `StringUtils.EMPTY`). Yani "boşluk" aslında "henüz yüklenmedi" durumu.

**Yükleme arka planda, tek iş parçacığında, sırayla yapılıyor:**

1. Dosya eklenince UI bir `PdfLoadRequest` yayınlar; `PdfLoadController` bunu alıp **tek iş parçacıklı** bir executor'a kuyruğa alır (`pdfsam-service\...\PdfLoadController.java:56` — `Executors.newSingleThreadExecutor()`).
2. `DefaultPdfLoadService.load` her dosyayı **sırayla**, dosyanın tamamını SAMBox ile parse ederek açar (`DefaultPdfLoadService.java:88` — `PDFParser.parse(...)`). PDF'te sayfa sayısı başlıkta hazır değildir; sayfa ağacının (xref + page tree) çözümlenmesi gerekir.
3. Parse bitince `DefaultSAMBoxLoader` `descriptor.pages(document.getNumberOfPages())` çağırır (`DefaultSAMBoxLoader.java:43`) ve `pages` observable olduğu için hücre kendiliğinden dolar. O ana kadarki boşluk + "Loading" sütunundaki spinner, dosyanın halâ parse edildiği süredir.

## Gecikmeyi uzatan etkenler

- **Büyük/karmaşık PDF dosyaları** — sayfa ağacı parse etmek zaman alır.
- **Sıralı işlem**: birden çok dosya eklediyseniz tek thread'de sırayla yüklenirler; öndeki büyük dosya arkadakilerin Pages'ını da geciktirir.
- **Üst üste ekleme**: önceki yükleme bitmeden dosya eklerseniz yeni istek kuyrukta bekler.
- **Yavaş disk / ağ sürücüsü / antivirüs taraması** — Windows'ta dosya ilk açılışta taranabilir.

Kısacası: bu bir hata değil, tasarım gereği asenkron yükleme — Pages değeri, dosya arka planda gerçekten açılıp parse edilinceye kadar bilinmiyor ve tablo o anda güncelleniyor. Gecikme uzunsa genelde dosya büyüklüğü veya kuyruktaki önceki yüklemelerden kaynaklanır.