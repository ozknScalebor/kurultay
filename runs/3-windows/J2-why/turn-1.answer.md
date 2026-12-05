## Finding

Soru niteliğinde bir istek: davranış bir hata değil, tasarım gereği **asenkron belge yükleme**. Kod incelendi, değişiklik yapılmadı. Zincir şöyle:

1. Kullanıcı dosyayı eklediğinde `SelectionTableToolbar.AddButton` bir `PdfLoadRequest` yayınlar (`pdfsam-ui-components/.../SelectionTableToolbar.java:101-104`) ve `SelectionTable.onLoadDocumentsRequest` satırı tabloya **hemen** ekler (`SelectionTable.java:538-554`). Bu yüzden satır anında görünür.
2. Ama satırdaki "Pages" sütunu doğrudan `descriptor.pages()` observable'ına bağlıdır (`IntColumn.java:44-46`), bu değer başlangıçta **0**'dır (`PdfDocumentDescriptor.java:54`), ve `IntColumn.PAGES.getTextValue` 0/negatif için bilinçli olarak **boş string** basar (`IntColumn.java:49-54`). Yani sayfa sayısı gelene kadar hücre boş görünür.
3. Sayfa sayısı ancak PDF **tamamen ayrıştırıldıktan sonra** bilinir: `PdfLoadController.request` yükleme işini `Executors.newSingleThreadExecutor()` ile tek arka plan iş parçacığına kuyruklar (`PdfLoadController.java:56,75-80`); `DefaultPdfLoadService.load` her belgeyi SAMBox `PDFParser.parse` ile tam parse eder (`DefaultPdfLoadService.java:76-91`) ve `DefaultSAMBoxLoader.accept` ancak o noktada `descriptor.pages(document.getNumberOfPages())` çağırır (`DefaultSAMBoxLoader.java:43`). Observable değişimi tablo hücresini güncelleyerek sütunu doldurur. Merge aracı `requires()` override etmediği için yalnızca `RequiredPdfData.DEFAULT` zinciri (`DefaultSAMBoxLoader`) çalışır (`Tool.java:55-57`).

Gecikmeyi büyüten etkenler:
- Executor tek iş parçacıklı: aynı anda eklenen çok sayıda dosya **sırayla** parse edilir; büyük/karmaşık/şifreli bir dosya arkadaki her şeyi geciktirir.
- Her ekleme yeni bir `PdfDocumentDescriptor` üretir (`SelectionTableToolbar.java:102`), önbellek yoktur; aynı dosya yeniden eklenirse yeniden parse edilir.
- Ek tespit (kusur): durum geçişleri `Platform.runLater` ile sarılırken (`DefaultPdfLoadService.java:99-101`) `descriptor.pages(...)` doğrudan arka plan iş parçacığında set edilir; `ObservableAtomicReference.set` dinleyicileri çağıran iş parçacığında tetikler (`ObservableAtomicReference.java:44-47`), yani tablo FX thread dışından güncellenir. Genelde çalışır ama JavaFX kuralına aykırıdır.

## Goal

Zorunlu bir düzeltme yok; istenirse Pages bilgisinin FX thread'inde yayınlanması ve yükleme sürerken hücrenin boş yerine bekleme durumu göstermesi sağlanabilir.

## Steps (opsiyonel iyileştirme)

1. `pdfsam-service/DefaultPdfLoadService.java` – `FINISHER`'daki desenle aynı şekilde, descriptor'a değer yazan `consumer.accept(document, current)` çağrısını (ve metadata yazımını) `Platform.runLater` içine alın; böylece `pages`/version/metadata FX thread'inde yayınlanır ve arka plan iş parçacığından JavaFX observable'larına yazma kural dışılığı ortadan kalkar.
2. `pdfsam-ui-components/IntColumn.java` (`PAGES`) – değer 0 iken boş yerine, satırın `descriptor().loadingStatus()`'u `LOADED`/`LOADED_WITH_USER_PWD_DECRYPTION` değilse "…" gibi bir bekleme göstergesi basın; `LoadingColumn` zaten spinner gösterdiği için bu sadece tutarlılık sağlar.
3. Bu adımlar sonrası kullanılmayan bir şey kalmaz; mevcut `PdfLoadController`/executor yapısı değişmez.

## Checks

- `mvn --batch-mode --update-snapshots -DskipTests verify`
- Headless GUI testleri: `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify`
- Etkilenecek mevcut testler: `SAMBoxPdfLoadServiceTest` (runLater asenkronluğu için `WaitForAsyncUtils`/FX-thread uzantısı gerekebilir), `IntegerColumnTest`, `MergeSelectionPaneTest`.

## Risks and open questions

- `pages` yazımını `Platform.runLater` içine almak, değer arka planda yazılıp hemen okunduğu senaryolarda (ör. kullanıcı sütun dolmadan "Çalıştır" tıklarsa) davranışı değiştirmez ama senkron bekleyen testlerde zamanlama düzeltmesi gerekebilir.
- Gecikmenin kullanıcı tarafından "hata" algılanıp algılanmadığı ürün kararıdır; en küçük iyileştirme 1. adımdır (thread disiplini), 2. adım salt görsel.