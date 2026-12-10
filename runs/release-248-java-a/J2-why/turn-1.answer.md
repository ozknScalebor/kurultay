## Finding

Sorun bir hata değil: **Pages sütunu, PDF arka planda tamamen parse edilene kadar bilinçli olarak boş çiziliyor.** Zincir şöyle:

1. Dosya eklendiğinde satır tabloya anında düşer (`SelectionTable.onLoadDocumentsRequest`, `pdfsam-ui-components/.../SelectionTable.java:538-554`); ama descriptor'daki `pages` alanı `new ObservableAtomicReference<>(0)` ile **0** başlar (`pdfsam-model/.../PdfDocumentDescriptor.java:54`).
2. Pages sütunu `data.descriptor().pages()` observable'ına bağlıdır ve değeri `null` ya da `<= 0` iken boş string çizer (`pdfsam-ui-components/.../IntColumn.java:44-53`). Bu sürede ilerleme, satır başındaki LoadingColumn durumu (REQUESTED/LOADING) ile bildirilir.
3. Yükleme, `PdfLoadController` içindeki **uygulama çapında tek, tek iş parçacıklı executor**da yapılır (`pdfsam-service/.../PdfLoadController.java:56, 76-80`) — PDF IO'nun FX thread'i dışında tutulması tasarım gereği.
4. `DefaultPdfLoadService.load` her belgeyi SAMBox `PDFParser.parse` ile **tamamı üzerinden** ayrıştırır (`DefaultPdfLoadService.java:76-95`); sayfa sayısı ancak bundan sonra `DefaultSAMBoxLoader.accept` içindeki `descriptor.pages(document.getNumberOfPages())` ile set edilir (`DefaultSAMBoxLoader.java:43`). O anda observable güncellenir ve hücre dolar.

Gecikmeyi uzatan etkenler: büyük PDF'ler (parse süresi), çok dosya eklenmesi (döngü sıralı işler, sonraki dosyalar bekler) ve executor'un uygulama genelinde tek olması (başka araçlardan gelen yükleme istekleri de aynı kuyruğa girer). İkincil bir tutarsızlık da saptadım: durum geçişleri `Platform.runLater` ile sarılırken (`DefaultPdfLoadService.java:99-101`) `pages`/metadata bildirimleri arka plan thread'inden doğrudan fırlatılıyor (`ObservableAtomicReference.java:44-47`) — gecikmenin nedeni değil ama düzeltilmeye değer.

## Goal (önerilen değişiklik)

Gecikmeyi tamamen kaldırmak mümkün değil (sayfa sayısı ancak sayfa ağacı parse edilerek bulunabilir); hedef: sayfa/metadata/durum bildirimlerini FX thread'inde tutarlı hale getirmek ve istenirse yükleme sırasında Pages hücresinde "…" yer tutucusu göstererek algılanan gecikmeyi maskelemek.

## Steps

1. `DefaultPdfLoadService.load` (pdfsam-service): `consumer.accept(document, current)` çağrısını `Platform.runLater(...)` içine al — maliyetli parse arka planda kalır, hızlı popülasyon (pages/version/metadata/durum) FX thread'inde yapılır; bununla `fxMoveStatusTo` gereksizleşirse kaldırılır.
2. (Opsiyonel, UX) `IntColumn.PAGES` hücresinde yükleme durumunda yer tutucu — minimal çözüm için atlanabilir.

## Checks

- `mvn --batch-mode --batch-mode -DskipTests verify` ile derleme; ardından `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify`.
- İlgili testler: `SAMBoxPdfLoadServiceTest`, `PdfLoadControllerTest` (pdfsam-service), `IntegerColumnTest` ve seçim tablosu testleri (pdfsam-ui-components).

## Risks and open questions

- Adım 1'de consumer'ın `runLater`'a alınması durum geçiş sırasını etkilememeli (pages LOADED'dan önce gelir); `SAMBoxPdfLoadServiceTest` ile doğrulanmalı.