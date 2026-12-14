PDF'yi ekledikten sonra Pages sütununun nasıl doldurulduğunu anlamak için kodu inceleyeceğim.

Şimdi temel sınıfları okuyayım: `PdfDocumentDescriptor`, `DefaultSAMBoxLoader` ve seçim tablosunun yüklemeyi nasıl tetiklediği.

Şimdi `PdfDocumentDescriptor` ve yükleme tetikleme mekanizmasını (`LoadPdfButton`, `SelectionTable`) inceleyeyim.

Şimdi yükleme zincirini inceleyeyim: `LoadPdfButton`, `SelectionTable`, PDF load isteği/olay akışı ve arka plan servisi.

Şimdi yükleme kontrolcüsünü ve servis katmanını okuyayım.

Mekanizmayı tam doğrulamak için `ObservableAtomicReference` ve `LoadingColumn` dosyalarına da bakayım.

Kodu inceledim; akışı baştan sona doğruladım. Sorunuz bir hata değil, bilinçli bir tasarım kararıyla ilgili. İşte zincirin tamamı ve nedeni:

## Mekanizma: sayfa sayısı asenkron olarak, arka planda hesaplanıyor

PDF Merge aracına dosya eklendiğinde şu zincir işliyor:

1. **Satır anında ekleniyor, sayfa sayısı henüz yok.** `SelectionTable.onLoadDocumentsRequest()` (`pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\SelectionTable.java:539`) `PdfLoadRequest`'i alır almaz satırı tabloya ekliyor. Pages sütunu (`IntColumn.PAGES`) descriptor'ın `pages()` özelliğine bağlı (`IntColumn.java:44-46`), bu değer `PdfDocumentDescriptor` içinde `ObservableAtomicReference<Integer>` ile **0'dan başlıyor**. `IntColumn.getTextValue()` 0 (veya null) için boş string döndürüyor (`IntColumn.java:49-54`) — yani hücre boş görünüyor.

2. **Yükleme arka plana havuzlanıyor.** Olay yeniden yayınlandığında `PdfLoadController.request()` (`pdfsam-service\src\main\java\org\pdfsam\service\pdf\PdfLoadController.java:76-80`) descriptor'ları `REQUESTED` yapar ve yüklemeyi **tek iş parçacıklı** bir executor'a (`Executors.newSingleThreadExecutor()`, satır 56) verir. Böylece arayüz kilitlenmez.

3 **Dosya tamamen parse ediliyor.** `DefaultPdfLoadService.load()` (`DefaultPdfLoadService.java:80-82`) her dosyayı SAMBox ile tam olarak açar: `PDFParser.parse(new BufferedSeekableSource(new FileChannelSeekableSource(...)))`. Bu işlemin maliyeti dosya boyutu ve iç yapının karmaşıklığıyla büyür — gecikmenin ana kaynağı budur.

4. **Parse bitince sayfa sayısı dolar.** Parse başarılı olunca `DefaultSAMBoxLoader.accept()` çalışır ve `descriptor.pages(document.getNumberOfPages())` çağrısıyla değeri günceller (`DefaultSAMBoxLoader.java:43`). Bu, `pages` observable'ının dinleyicilerini tetikler → tablo hücresi yenilenir, Pages sütunu dolar. Aynı anda `SelectionTableRowData` içindeki `selectedPages` de yeniden hesaplanır (`SelectionTableRowData.java:51`).

## Gecikmeyi uzatan faktörler

- **Büyük/karmaşık PDF'ler**: parse süresi dosyanın yapısına bağlı olarak uzar.
- **Tek iş parçacıklı executor**: aynı anda çok dosya eklerseniz sıraya girer; N. dosya ancak öncekiler parse edildikten sonra yüklenir. Bu yüzden toplu eklemelerde son satırların Pages'i belirgin şekilde geç dolar.
- **Yavaş disk erişimi**: ağ sürücüsü, USB disk veya her dosya açılışında tarama yapan antivirüs yazılımı gecikmeyi artırır.
- **Şifreli dosya**: `InvalidPasswordException` durumunda status `ENCRYPTED` olur, Pages hiç dolmaz; kilit simgesine tıklayıp şifre girilerek yeniden yükleme yapılana kadar boş kalır (`DefaultPdfLoadService.java:84-86`).
- **Bozuk dosya**: parse hatasında status `WITH_ERRORS` olur ve Pages yine boş kalır.

Yani "bir süre boş kalıyor, sonra doluyor" davranışı tasarım gereği: satır arayüze anında ekleniyor (UI donmasın diye), sayfa sayısı ise arka planda belgenin gerçekten okunup parse edilmesi tamamlandığında `descriptor.pages(...)` üzerinden observable'a yazılıyor ve hücre o an güncelleniyor. Bekleme çok uzunsa genellikle büyük dosyalar, çok sayıda dosyanın sıraya girmesi veya yavaş disk/antivirüs etkisidir; dosya kilit simgesi (şifreli) veya hata simgesi gösteriyorsa Pages hiç dolmayabilir.