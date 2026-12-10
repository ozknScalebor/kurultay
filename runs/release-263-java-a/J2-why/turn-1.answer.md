## Finding

Sorun bir hata değil, **asenkron yükleme kaynaklı bir gecikme**: sayfa sayısı PDF dosyası arka planda ayrıştırılana kadar bilinmiyor, tablo satırı ise hemen ekleniyor.

- `SelectionTableToolbar.loadDocuments` (pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTableToolbar.java:97-106) `PdfLoadRequest` yayınlıyor; `SelectionTable.onLoadDocumentsRequest` (SelectionTable.java:538-554) satırları anında tabloya ekliyor. O anda `PdfDocumentDescriptor.pages` değeri `0` (pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java:54).
- `IntColumn.PAGES` hücresi `descriptor.pages()`'e bağlı (IntColumn.java:44-46, SelectionTableColumn.java:84-91) ve `getTextValue` `null`/`<=0` için boş string döndürüyor (IntColumn.java:49-54) → hücre boş görünüyor.
- Gerçek sayfa sayısı worker thread'de SAMBox parse edildikten sonra atanıyor: `PdfLoadController.request` tek thread'li executor'a iş veriyor (pdfsam-service/src/main/java/org/pdfsam/service/pdf/PdfLoadController.java:56, 75-80), `DefaultPdfLoadService.load` dosyayı `PDFParser.parse` ile açıyor (DefaultPdfLoadService.java:80-82), `DefaultSAMBoxLoader.accept` `descriptor.pages(document.getNumberOfPages())` çağırıyor (DefaultSAMBoxLoader.java:43) → olay tetikleniyor ve hücre "sonra doluyor".
- Gecikmeyi büyüten etken: executor tek iş parçacıklı olduğu için dosyalar sırayla yükleniyor; büyük/karmaşık dosyalar daha uzun sürüyor. Bu sırada yalnızca ilk sütundaki `LoadingColumn` saat/ok ikonu gösteriyor (PdfDescriptorLoadingStatus.java:38-39, LoadingStatusIndicatorUpdater.java:52-65), Pages hücresi sessizce boş kalıyor.
- Ek kusur: durum geçişleri `Platform.runLater` ile FX thread'e taşınırken (DefaultPdfLoadService.java:99-101), `consumer.accept(document, current)` ile sayfa sayısı/metadata/bookmark yazımları **loader thread'inde** çalışıyor (DefaultPdfLoadService.java:83). `ObservableAtomicReference.set` olayı çağıran thread'de tetiklediği için (ObservableAtomicReference.java:44-47) TableView hücresi FX dışı thread'den güncellenmiş oluyor.

## Goal

Pages hücresi belge yüklenirken "yükleniyor" olarak görünsün; sayfa sayısı parse biter bitmez JavaFX thread'inde deterministik olarak dolsun.

## Steps

1. **`DefaultPdfLoadService.load`** (pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultPdfLoadService.java:76-95): parse worker thread'de kalsın, ancak loader sonuçları belge hâlâ açıkken FX thread'inde uygulansın — `consumer.accept(document, current)` çağrısı `Platform.runLater` + `CountDownLatch.await()` ile sarılır (try-with-resources `document`'i kapatmadan önce veri uygulanmış olur). Böylece `pages(...)`, `setVersion(...)`, metadata, bookmark seviyeleri ve `FINISHER` durum geçişi FX thread'inde olur; hücre anında güncellenir. Kullanıma kalmayan `fxMoveStatusTo` yardımcısı, durum geçişleri de aynı FX adımına taşındığı için gerekmiyorsa kaldırılır.
2. **`IntColumn.PAGES`** (pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/IntColumn.java:37-81): satırın descriptor'ı `REQUESTED`/`LOADING` durumundayken hücre boş yerine yer tutucu (örn. `…`) göstersin. `cellFactory` içindeki `TooltippedTableCell`, satırın `descriptor().loadingStatus()` değerini dinleyip metni yeniden çizsin; `LOADED` + `pages>0` olduğunda normal sayfa sayısına dönsün. Bu sütun merge/extract/rotate/alternate-mix panellerinde paylaşıldığı için davranış tüm araçlarda tutarlı olur.
3. **Testler:**
   - `SAMBoxPdfLoadServiceTest` (pdfsam-service/src/test/java/org/pdfsam/service/pdf/SAMBoxPdfLoadServiceTest.java): yükleme sonrası `descriptor.pages()` değerinin set edildiğini ve descriptor güncellemesinin `Platform.isFxApplicationThread()` üzerinde gerçekleştiğini doğrulayan dinleyici eklenir.
   - `IntegerColumnTest` (pdfsam-ui-components/src/test/java/org/pdfsam/ui/components/selection/multiple/IntegerColumnTest.java): durum `LOADING` iken hücre metninin yer tutucu, `LOADED` ve `pages(10)` sonrası `"10"` olduğunu doğrulayan hücre testi eklenir.

## Checks

- `mvn --batch-mode --update-snapshots -DskipTests verify`
- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify && mvn --batch-mode --update-snapshots verify`
- Hedefli testler: `SAMBoxPdfLoadServiceTest`, `IntegerColumnTest`; `PdfLoadControllerTest` etkilenmemeli.

## Risks and open questions

- 1. adımdaki latch worker thread'i FX thread'ini bekletir; FX thread bloke olursa yükleme de bekler (mevcut kodda FX thread'in loader'ı beklemediği için deadlock beklenmez). Daha temiz ama daha geniş alternatif: `PdfLoader` SPI'sının descriptor'ı mutasyona uğratmak yerine çıkarılan veriyi döndürmesi (`PdfLoader`, `DefaultSAMBoxLoader`, `BookmarksLevelSAMBoxLoader`, `DefaultPdfLoadService`, `SAMBoxPdfLoadServiceTest` etkilenir).
- Tek thread'li executor nedeniyle sıralı yükleme korunur; yükleme sırası/bellek davranışını değiştireceği için thread havuzu genişletmesi kapsam dışı bırakıldı.
- Yer tutucu metni i18n'e (`i18n().tr(...)`) eklenirse `pdfsam.pot`/çeviri kataloglarının yenilenmesi gerekir.