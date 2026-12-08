## Finding

Bu bir hata değil, tasarım gereği asenkron yüklemenin görünür hâli: satır tabloya hemen ekleniyor ama sayfa sayısı ancak dosya arka planda çözümlenince hesaplanıyor. Zincir (dosya:line doğrulanmış):

1. **Satır anında ekleniyor, sayfa sayısı 0 ile başlıyor.** Merge aracında "_Add" (veya sürükle-bırak, PDF listesi) bir `PdfLoadRequest` yayınlar (`pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTableToolbar.java:97-106`). `SelectionTable.onLoadDocumentsRequest` (`SelectionTable.java:538-554`, `priority = Integer.MIN_VALUE` ile önce çalışır) satırları hemen tabloya ekler ve isteği tekrar yayınlar (satır 553). Yeni descriptor'ın `pages` alanı `ObservableAtomicReference<Integer>` olup başlangıç değeri **0** (`pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java:54`). `IntColumn.PAGES` bu değere bağlanır ve değer null veya ≤ 0 ise bilinçli olarak **boş string** yazar (`pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/IntColumn.java:44-54`).

2. **Yükleme FX thread'inin dışında, tek iş parçacıklı executor'da yapılır.** `PdfLoadController.request` descriptor'ları `REQUESTED` yapıp yüklemeyi `Executors.newSingleThreadExecutor()`'a devreder (`pdfsam-service/src/main/java/org/pdfsam/service/pdf/PdfLoadController.java:56,76-80`). Gecikmenin ana kaynağı SAMBox'ın `PDFParser.parse(...)` çağrısıdır: belgenin tamamı (xref/trailer) okunur ve süre dosya boyutuyla büyür (`pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultPdfLoadService.java:76-95`).

3. **Sayfa sayısı ancak parse bitince set edilir.** `DefaultSAMBoxLoader.accept` `descriptor.pages(document.getNumberOfPages())` çağırır (`pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java:43`), ardından durum `Platform.runLater` ile `LOADED`'a taşınır (`DefaultPdfLoadService.java:58-64,99-101`). `pages.set(...)` observable'ı tetikler (`pdfsam-model/src/main/java/org/pdfsam/model/ObservableAtomicReference.java:44-47`) ve hücre o anda dolar.

Gecikmeyi büyüten ikinci etken: executor **tek iş parçacıklı**, yani birden çok dosya sırayla yüklenir; sonraki satırların "Pages" hücresi sırası gelene kadar boş kalır. Merge aracı `requires()`'ı override etmediğinden zincirde yalnızca `DefaultSAMBoxLoader` + FINISHER vardır (`pdfsam-model/src/main/java/org/pdfsam/model/tool/Tool.java` default'u `RequiredPdfData.DEFAULT`); bookmark taraması gecikmeye katkı yapmaz.

Ayrıca bir threading notu: durum geçişleri `Platform.runLater` ile FX thread'ine taşınırken (`DefaultPdfLoadService.fxMoveStatusTo`), `pages` değeri loader arka plan thread'inde set edilip dinleyicileri o thread'de ateşliyor. TableView bunu gözlemlediği için hücre güncellemesi teknik olarak FX thread dışında gerçekleşiyor — pratikte çalışıyor ama JavaFX threading kuralına aykırı ve tutarsız render riski taşıyor.

## Goal

Davranış açıklanmıştır;Pages sütununun "bir süre boş kalıp dolması" normal çalışma şeklidir. Kod değişikliği gerekmiyor. İstenirse yapılabilecek iyileştirme aşağıda.

## Steps (önerilen iyileştirme — onaylanirse uygulanir)

1. `DefaultPdfLoadService` içinde descriptor'a yazılan tüm değerleri FX thread'inde teslim et: `consumer.accept(...)` zincirinin sonunda `pages`/metadata setini `Platform.runLater` ile sarmala; mevcut `fxMoveStatusTo` desenini (satır 99-101) veri setine de uygula. Böylece `ObservableAtomicReference` dinleyicileri FX thread'inde ateşlenir.
2. (Opsiyonel UX) `IntColumn.PAGES` hücresi boşken "…" gibi nötr bir gösterge koymak; `LoadingColumn` zaten yükleme durumunu gösterdiği için mevcut boşluğu korumak da makul.
3. Bu adımdan artık kullanılmayan bir şey kalmazsa temizle.

## Checks

- Derleme: `mvn --batch-mode --update-snapshots -DskipTests verify`
- Headless test: `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify`; özellikle `SAMBoxPdfLoadServiceTest`, `PdfLoadControllerTest` ve tablo testleri (`MultipleSelectionPaneTest`, `SelectionTableWithoutDuplicateTest`).

## Risks and open questions

- Adım 1 yalnızca değerin teslim edildiği thread'i düzeltir, davranışı değiştirmez; ancak `Platform.runLater` sıralaması nedeniyle `pages` ile `LOADED` durumunun görsel sırası testlerle teyit edilmelidir.
- Açık soru: Beklenti daha hızlı dolması mı (tek iş parçacıklı executor'un eşzamanlıya açılması tartışılır; SAMBox bellek maliyeti var), boşluk yerine gösterge mi, yoksa yalnızca açıklama mı? Şu anki davranış tasarım gereği "yükleme bitene kadar boş".