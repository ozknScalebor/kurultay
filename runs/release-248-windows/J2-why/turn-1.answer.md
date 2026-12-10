## Finding

Soru: "Merge aracında PDF ekledikten sonra Pages sütunu neden bir süre boş kalıyor, sonra doluyor?" Cevap: bu bir hata değil, tasarım gereği **asenkron yükleme** davranışıdır. Kanıt zinciri:

1. **Satır anında eklenir ama sayfa sayısı henüz yok.** Dosya eklendiğinde `SelectionTableToolbar` bir `PdfDocumentDescriptor` oluşturup `PdfLoadRequest` yayınlar (pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTableToolbar.java:101-102); `SelectionTable.onLoadDocumentsRequest` satırı hemen tabloya ekler ve eventi yeniden yayınlar (SelectionTable.java:538-554). Descriptor'daki `pages` gözlemlenebilir alanı **0 ile başlar** (pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java:54).

2. **Pages hücresi 0'ı bilinçli olarak boş çizer.** `IntColumn.PAGES` hücresi `data.descriptor().pages()`'e bağlıdır ve değer ≤ 0 iken `StringUtils.EMPTY` döndürür (pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/IntColumn.java:44-54). Yani "boşluk" = "belge henüz ayrıştırılmadı".

3. **Yükleme arka planda, tek iş parçacıklı kuyrukta yapılır.** `PdfLoadController` tüm yüklemeleri `Executors.newSingleThreadExecutor()` üzerinde sıraya alır (pdfsam-service/src/main/java/org/pdfsam/service/pdf/PdfLoadController.java:56 ve 75-80). Önceki büyük belge hâlâ yükleniyorsa veya art arda dosya eklendiyse yeni istek kuyrukta bekler; bu bekleyiş gecikmenin önemli bir kısmını açıklar.

4. **Sayfa sayısı ancak tam parse bitince gelir.** `DefaultPdfLoadService.load` her belgeyi SAMBox `PDFParser.parse` ile baştan sona ayrıştırır; süre dosya boyutu/karmaşıklığıyla artar (pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultPdfLoadService.java:76-95). Merge aracı `Tool.requires()` varsayılanını kullandığı için (pdfsam-model/src/main/java/org/pdfsam/model/tool/Tool.java:55) `DefaultSAMBoxLoader` çalışır ve `descriptor.pages(document.getNumberOfPages())` çağrısı **yalnızca o anda** gözlemlenebilir alanı tetikleyip hücreyi doldurur (pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java:43). Yükleme boyunca ilerleme sinyali, yanındaki `LoadingColumn` durum göstergesidir (REQUESTED/LOADING ikonları).

Yan gözlem: durum geçişleri `Platform.runLater` ile FX thread'ine taşınırken (DefaultPdfLoadService.java:99-101) `pages` değeri doğrudan loader thread'inden set ediliyor — UI güncellemesi FX-thread invariant'ı açısından tutarsız, ama gecikmenin sebebi bu değil.

## Goal

Davranış beklenen olduğu için zorunlu kod değişikliği yok; onaylanırsa amaç, Pages sütununun daha kısa ve öngörülebilir sürede dolması ve `pages` güncellemesinin FX thread'ine taşınmasıdır.

## Steps

1. `PdfLoadController` (pdfsam-service): `Executors.newSingleThreadExecutor()` yerine küçük sabit havuz (örn. `newFixedThreadPool(2)`); her descriptor bağımsız ayrıştırıldığından paralel yükleme güvenlidir ve büyük dosyanın kuyruğu bloklaması önlenir.
2. `DefaultSAMBoxLoader.accept` (pdfsam-service): `descriptor.pages(...)` çağrısını `Platform.runLater` içine alıp `DefaultPdfLoadService`'teki `fxMoveStatusTo` kalıbıyla birleştirmek — UI güncellemesi FX thread'ine taşınır.

## Checks

- `mvn --batch-mode --update-snapshots -DskipTests verify` ile derleme; ardından headless UI test komutu.
- `pdfsam-service` testleri: `SAMBoxPdfLoadServiceTest` (pages dolumu), `PdfLoadControllerTest` (event → executor akışı), `DefaultSAMBoxLoaderTest`.
- UI: `MultipleSelectionPaneTest` ve `IntegerColumnTest` mevcut kapsamla doğrulama.

## Risks and open questions

- Paralel yükleme, eşzamanlı her parse için bir `PDDocument` bellekte tutar; düşük bellekli ortamlarda havuz 1'de bırakılabilir. Yükleme sırası artık kesin FIFO olmaz (kullanıcı için fark edilmesi zor).
- Bu bir "neden" sorusu olduğundan adım 1-2 opsiyoneldir; onay gelmezse kod değişikliği yapılmaz (status: soru yanıtı, plan onaya hazır).