Bunu koddan doğrulayayım — Merge aracında dosya eklendiğinde sayfa sayısının nasıl/nereden geldiğine bakıyorum.

Tablo satırındaki değer `descriptor.pages()` üzerinden geliyor ve başlangıçta 0. Şimdi bu değeri asıl dolduran yükleme mekanizmasına bakayım.

İşleyiş neredeyse net; son olarak loader'ın kendisine ve tablonun yükleme isteğini ne zaman gönderdiğine bakayım.

Buldum — davranış koddaki asenkron yükleme tasarımından kaynaklı. İşleyiş şöyle:

## Neden boş kalıyor?

Merge tablosuna dosya eklendiğinde sayfa sayısı **o anda dosyadan okunmaz**. Satır hemen eklenir ama `PdfDocumentDescriptor` içindeki `pages` alanı `0` ile başlar ve PDF arka planda çözümlenene kadar boş kalır:

1. **Satır anında eklenir, istek kuyruğa girer** — `SelectionTable` bir `PdfLoadRequest` olayı yayınlar (`pdfsam-ui-components/.../selection/multiple/SelectionTable.java:669`).

2. **Yüklemeler tek bir arka plan thread'inde sıraya dizilir** — `PdfLoadController`, istekleri `Executors.newSingleThreadExecutor()` ile işler (`pdfsam-service/.../PdfLoadController.java:59`). Yani uygulama genelinde tüm PDF yüklemeleri tek sıra halinde, dosya dosya işlenir.

3. **Belge tamamen parse edilir** — `DefaultPdfLoadService`, dosyayı SAMBox ile tam olarak açar: `PDFParser.parse(new BufferedSeekableSource(new FileChannelSeekableSource(...)))` (`pdfsam-service/.../DefaultPdfLoadService.java:84`). Sayfa sayısını hızlı bir başlıktan değil, belgenin gerçek yapısını (xref, şifre çözme vb.) okuyarak öğrenir.

4. **Parse bitince değer yayılır** — `DefaultSAMBoxLoader` değeri set eder: `descriptor.pages(document.getNumberOfPages())` (`pdfsam-service/.../DefaultSAMBoxLoader.java:43`).

5. **Sütun o an dolar** — Merge'deki "Pages" sütunu (`IntColumn.PAGES`) doğrudan `descriptor.pages()`'e bağlıdır ve **0 ve altındaki değerleri bilerek boş gösterir** (`item > 0` şartı, `pdfsam-ui-components/.../IntColumn.java:58`). Değer gelince hücre ve alttaki toplam sayfa etiketi güncellenir.

## Gecikmeyi uzatan etkenler

- **Büyük/karmaşık PDF**: tam parse gerektiği için dosya ne kadar büyükse o kadar yavaş.
- **Yavaş disk veya ağ sürücüsü**: okuma süresi doğrudan etki eder.
- **Çok dosya eklemek**: tek thread'li kuyruk nedeniyle dosyalar sırayla dolar; son dosyanın sayfası en geç görünür.
- **Başka bir araçta eşzamanlı yükleme**: executor tüm araçlar için ortak olduğundan kuyruk birikebilir.
- **Şifreli PDF**: yüklenemez, `ENCRYPTED` durumunda kalır; şifre girilene kadar Pages hiç dolmaz.
- Durum güncellemeleri `Platform.runLater` ile FX thread'ine aktarıldığı için küçük bir ek gecikme de olur.

Özetle bu bir hata değil, kasıtlı bir tasarım: arayüzün donmaması için yükleme arka plana atılmış; yüklenene kadar satırın yanındaki **LoadingColumn**'da yükleniyor göstergesi döner, Pages o sırada bilinçli olarak boş bırakılır. Gecikme aşırı uzuyorsa genellikle sebep büyük dosya, ağ paylaşımı veya kuyruğa girmiş çok sayıda belgedir.