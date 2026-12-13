Bu depo PDFsam'ın kaynak kodudur, o halde kodu inceleyip Pages sütununun nasıl doldurulduğuna bakalım. Muhtemelen `pdfsam-ui-components` içinde seçim tablosu ile ilgili bir yerdedir.

`PdfDocumentDescriptor.pages`, sıfırla başlayan ve daha sonra güncellenen bir observable property'dir. Şimdi, bunu aslında kimin set ettiğini (yani, belgeyi yükleyen servisi) bulalım:

Şimdi `pages` değerinin gerçekte nerede doldurulduğunu (loader) ve Pages sütununun tabloya nasıl bağlandığını bulayalım:

Kod tabanını inceledim; bu davranışın nedeni PDFsam'ın mimarisinde bilinçli olarak yapılmış bir tasarım. İşte akış ve sebep:

## Ne oluyor? (kaynak koddaki akış)

1. **Satır anında ekleniyor, ama sayfa sayısı henüz yok.** Merge aracında dosya eklendiğinde tabloya (`SelectionTable.onLoadDocumentsRequest`) hemen bir satır düşüyor ve `PdfDocumentDescriptor` oluşturuluyor. Bu nesnedeki `pages` alanı `ObservableAtomicReference<Integer>` ile **0 olarak başlıyor** (`PdfDocumentDescriptor.java`). Sayfa sayısı sütunu (`IntColumn.PAGES`, başlığı "Pages") bu property'ye bağlı ve `getTextValue` içinde `item > 0` kontrolü var — yani değer 0 veya daha küçükse hücre **bilinçli olarak boş** gösteriliyor.

2. **Sayfa sayısı için PDF'in gerçekten "açılıp" okunması gerekiyor.** Dosya adı, boyut, değişiklik tarihi gibi bilgiler dosya sisteminden anında okunabilir; ama sayfa sayısı dosya sisteminde yazılı değildir. Bu yüzden `PdfLoadRequest` yayınlanıyor ve `PdfLoadController`, yükleme işini **tek iş parçacıklı (single-thread) bir executor'a** havuzluyor. UI'nin donmaması için bu işlem **arka planda** yapılıyor.

3. **Arka planda tam bir PDF parse ediliyor.** `DefaultPdfLoadService`, SAMBox ile belgeyi `PDFParser.parse(...)` ile açıyor (şifre kontrolü, bozuk dosya kurtarma dahil). Parse bitince loader zinciri çalışıyor ve **`DefaultSAMBoxLoader.accept(...)` içinde `descriptor.pages(document.getNumberOfPages())` çağrısı** sayfa sayısını set ediyor (aynı anda versiyon ve metadata da).

4. **UI güncellemesi kuyruğa alınıyor.** Durum güncellemeleri `Platform.runLater` ile JavaFX thread'ine aktarılıyor; property değişince sayfanın "Pages" hücresi doluyor. Bu sırada "Loading" sütunundaki gösterge de REQUESTED → LOADING → LOADED durumlarını gösteriyor.

## Yani "bir süre boş kalması" normal mi?

Evet, tasarım gereği normal — sayfa sayısı ancak belge başarılı şekilde parse edildiğinde bilinebildiği için asenkron dolduruluyor. Süreyi uzatan etkenler:

- **Büyük/karmaşık PDF'ler**: parse süresi dosyanın boyutu ve iç yapısıyla (sayfa ağacı, şifreleme, hasarlı nesneler) artıyor.
- **Tek iş parçacıklı yükleyici**: dosyalar sırayla yüklenir. Birden çok dosya eklediyseniz (özellikle büyük bir dosya önce eklendiyse), sonraki satırların Pages sütunu sırası gelene kadar boş kalır.
- **Yavaş kaynak**: ağ paylaşımı/USB disk, antivirüsün dosyayı açılışta taraması vb.
- **UI meşguliyeti**: son güncelleme `Platform.runLater` ile FX thread'ine kuyruklanır; arayüz yoğunken görsel güncelleme biraz gecikebilir.

## Ne zaman şüphelenmeli?

Pages sütunu hiç dolmuyorsa:
- Dosya **şifreli** olabilir → durum `ENCRYPTED` olur ve PDFsam şifre penceresi açar (`InvalidPasswordException` yakalanır).
- Dosya **bozuk** olabilir → durum `WITH_ERRORS` olur ve log'da hata görünür ("An error occurred loading the document").

Kısacası: gecikme, PDF'in arka planda asenkron olarak tamamen okunup sayfa sayısının ancak o zaman descriptor'a yazılması ve bunun UI'ye observable property üzerinden yansıtılmasından kaynaklanıyor — beklendik bir davranış, hata değil.