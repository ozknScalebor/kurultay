## Finding

Bu davranış büyük olasılıkla hata değil, **tasarım gereği asenkron yükleme**: satır tabloya hemen ekleniyor ama sayfa sayısı ancak PDF arka planda parse edildikten sonra biliniyor. `Pages` sütunu da "bilinmiyor" durumunu boş string olarak çiziyor. Kod üzerinden akış (güven: yüksek):

1. **Satır hemen eklenir, sayfa sayısı henüz 0'dır.** `SelectionTableToolbar.AddButton.loadDocuments` (`pdfsam-ui-components/.../SelectionTableToolbar.java:97-105`) her dosya için `PdfDocumentDescriptor` yaratıp `PdfLoadRequest` yayınlar. `SelectionTable.onLoadDocumentsRequest` (`SelectionTable.java:538-554`) satırları **hemen** `getItems().addAll(...)` ile tabloya koyar (547) ve olayı tekrar yayınlar (553). `PdfDocumentDescriptor` içinde `pages` başlangıçta `0`'dır (`PdfDocumentDescriptor.java:54`).
2. **0 değeri boş hücre olarak çizilir.** `IntColumn.PAGES.getTextValue` yalnızca `item > 0` ise sayıyı döndürür, aksi halde `StringUtils.EMPTY` (`IntColumn.java:49-54`). Yani "henüz yüklenmedi" ile "0 sayfa" aynı şekilde, boş hücre olarak görünür. (Karşılaştırma: `SelectedPagesColumn.getTextValue` `item >= 0` kabul ettiği için "Selected pages" sütunu bu sırada `0` gösterir — `SelectedPagesColumn.java:54-59`.)
3. **Gerçek sayı arka planda, tek thread'li bir kuyrukta hesaplanır.** `PdfLoadController.request` (`pdfsam-service/.../PdfLoadController.java:75-80`) durumu `REQUESTED` yapar ve yüklemeyi `Executors.newSingleThreadExecutor()`'a (56) verir. `DefaultPdfLoadService.load` (`DefaultPdfLoadService.java:76-95`) `PDFParser.parse(...)` ile dosyayı açar; `DefaultSAMBoxLoader.accept` (`DefaultSAMBoxLoader.java:42-44`) `descriptor.pages(document.getNumberOfPages())` çağırır. Merge aracı `requires()`'i ezmediği için `RequiredPdfData.DEFAULT` kullanılır (`Tool.java:55-57`), yani sayfa sayısını yazan loader budur.
4. **Değer gelince hücre kendiliğinden dolar.** Sütun `data.descriptor().pages()` observable'ına bağlıdır (`IntColumn.java:44-46`, `SelectionTableColumn.cellValueFactory` → `SelectionTableColumn.java:84-91`); `pages(...)` çağrısı `fireValueChangedEvent()` tetikler (`ObservableAtomicReference.java:44-47`) ve hücre güncellenir.

Bu süre boyunca satırın ilk sütunundaki durum ikonu `REQUESTED` (saat) / `LOADING` gösterir (`PdfDescriptorLoadingStatus.java:38-39`) — yani boş `Pages` hücresi "yükleniyor" demektir.

**Gecikmeyi uzatabilecek iki ek faktör:**
- Yükleme executor'ı **tüm araçlar için ortak ve tek thread'lidir** (`PdfLoadController.java:56`); büyük/çok sayıda PDF ya da başka bir aracın yüklemesi sıraya girer, boş kalma süresi uzar.
- `pages` değeri **JavaFX Application Thread dışında** set edilir: `DefaultSAMBoxLoader.accept` loader thread'inde çalışır, oysa durum geçişleri `Platform.runLater` ile FX thread'ine taşınır (`DefaultPdfLoadService.java:99-101`). Dolayısıyla hücre güncellemesi ve `SelectionTableRowData`'daki `selectedPages` hesabı (`SelectionTableRowData.java:51`) FX thread'i dışında tetiklenir; bu, projenin "UI mutasyonları FX thread'inde" invariant'ına aykırıdır ve görsel güncellemenin bir sonraki pulse'a kalmasına/seyrek olarak yarış durumuna yol açabilir (güven: orta — gecikmenin ana sebebi parse'ın kendisidir).

## Goal

Rapor edilen "önce boş, sonra dolu" davranışının asenkron yüklemeden kaynaklandığını netleştirmek; istenirse boş kalma süresini ve olası thread ihlalini giderecek minimal düzeltmeyi tanımlamak.

## Steps

1. **Önce ölçüm/doğrulama (kod değişikliği yok):** Gecikme büyük PDF'lerde ve arka arkaya eklemede uzuyorsa neden parse + tek thread'li kuyruktur; `LoadingColumn` ikonunun `REQUESTED`/`LOADING` gösterdiğini teyit etmek yeterlidir. Bu durumda davranış beklenen davranıştır, değişiklik gerekmez.
2. **Thread ihlali giderilmek istenirse:** `DefaultSAMBoxLoader.accept` (`pdfsam-service/.../DefaultSAMBoxLoader.java:42-54`) içinde descriptor'a yazan kısmı `Platform.runLater` ile FX thread'ine taşımak (mevcut `DefaultPdfLoadService.fxMoveStatusTo` kalıbıyla aynı). PDF parse'ı ve `BookmarksLevelSAMBoxLoader` gibi outline gezen loader'lar arka planda kalmalı; yalnızca descriptor mutasyonu taşınmalı, aksi halde UI donar.
3. **İsteğe bağlı UX iyileştirmesi:** `IntColumn.PAGES.getTextValue`/`cellFactory` (`IntColumn.java:49-79`) `0` için boş yerine "yükleniyor" benzeri bir yer tutucu gösterebilir; bu, `PdfDescriptorLoadingStatus` ile birlikte değerlendirilmelidir çünkü gerçek 0 sayfalı belge ile "henüz bilinmiyor" aynı değeri taşır.

## Checks

- Mevcut testler: `IntegerColumnTest` (`pdfsam-ui-components/.../IntegerColumnTest.java`) `getTextValue(0)`/negatif için boş string beklentisini, `SAMBoxPdfLoadServiceTest` ve `DefaultSAMBoxLoaderTest` (`pdfsam-service/src/test/...`) parse sonrası `pages` değerini doğrular — değişiklik sonrası bunlar koşulmalı.
- Adım 2 uygulanırsa: `DefaultSAMBoxLoaderTest`'e descriptor güncellemesinin FX thread'inde yapıldığını (`Platform.isFxApplicationThread()`) ve `pages` değerinin `WaitForAsyncUtils` sonrası göründüğünü assert eden bir test eklenmeli.
- Doğrulama komutları: `mvn --batch-mode --update-snapshots -DskipTests verify` ve headless UI testleri için `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify`.

## Risks and open questions

- `pages` güncellemesini FX thread'ine taşımak, `LOADED` durum geçişi ile `pages` yazımının sırasını değiştirebilir; `SplitToolPanel.addOnLoaded` gibi yükleme sonrası `pages().getValue()` okuyan dinleyiciler (`SplitToolPanel.java:68`) etkilenebilir — sıralama korunmalı.
- Bu oturumda yalnızca statik kod incelemesi yapıldı; uygulama çalıştırılıp gecikme süresi ölçülmedi. Gecikme küçük PDF'lerde de saniyeler sürüyorsa parse dışı bir neden (ör. kuyrukta birikme) ayrıca incelenmeli.