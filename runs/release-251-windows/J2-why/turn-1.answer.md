## Bulgu

Soru bir "neden" sorusu olduğu için kod değişikliği yapılmadı (status: no_change); zincir uçtan uca doğrulandı. Merge aracında Pages sütununun bir süre boş kalmasının nedeni:

1. **Satır hemen eklenir ama sayfa sayısı henüz yoktur.** `PdfDocumentDescriptor.pages` başlangıç değeri `0` olan bir `ObservableAtomicReference<Integer>`dır (`pdfsam-model/.../PdfDocumentDescriptor.java:54`). `IntColumn.PAGES.getTextValue` değeri `null` veya `<= 0` ise boş string basar (`pdfsam-ui-components/.../IntColumn.java:49-54`) — boş hücre bu yüzden.
2. **Yükleme tamamen asenkron.** Dosya ekleme → `FilesDroppedEvent` → `FilesDropController` → `PdfLoadRequest`; `SelectionTable.onLoadDocumentsRequest` (`SelectionTable.java:538-554`, priority `MIN_VALUE`) satırları anında tabloya ekleyip event'i tekrar yayınlar. `PdfLoadController.request` descriptor'ları `REQUESTED` yapıp **tek iş parçacıklı global bir executor** kuyruğuna atar (`PdfLoadController.java:56, 76-80`).
3. **Sayfa sayısı ancak tam parse bitince gelir.** `DefaultPdfLoadService.load` her PDF'i SAMBox ile tam parse eder (`DefaultPdfLoadService.java:80-82`); merge aracı `RequiredPdfData.DEFAULT` istediğinden `DefaultSAMBoxLoader` çalışır ve `descriptor.pages(document.getNumberOfPages())` ile sayfa sayısı set edilir (`DefaultSAMBoxLoader.java:43`). Observable ateşlenince hücre dolar.

Boşluk süresi = kuyruk bekleme + tam belge parse süresi. Büyüten etkenler: tek thread'li sıralı kuyruk (tüm araçlar paylaşıyor), sayfa sayısının ucuz bir trailer okuması yerine tüm belge parse edilerek alınması, büyük/karmaşık PDF'ler. Ayrıca tutarsızlık: durum geçişleri `Platform.runLater` ile FX thread'ine alınırken (`DefaultPdfLoadService.java:99-101`) `pages` set'i worker thread'inde yapılıyor (`ObservableAtomicReference.java:44-47` dinleyicileri o thread'de tetikliyor).

Raporlama dilinin Türkçe olması istendiği için bu özet ve bulgu raporu Türkçedir; dosya/sınıf adları olduğu gibi bırakılmıştır.