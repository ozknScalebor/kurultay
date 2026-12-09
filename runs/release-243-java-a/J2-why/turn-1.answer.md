status: no_change — davranış tasarım gereği; nedeni buldum, kod değişikliği gerekmiyor.

## Finding
Merge aracında Pages sütununun önce boş kalıp sonra dolmasının nedeni, sayfa sayısının PDF arka planda tamamen ayrıştırıldıktan sonra bilinmesi:

1. **Satır hemen eklenir ama sayfa sayısı 0'dır:** "Add" düğmesi `PdfLoadRequest` yayınlar (`SelectionTableToolbar.AddButton.loadDocuments`, SelectionTableToolbar.java:97-106); `SelectionTable.onLoadDocumentsRequest` (SelectionTable.java:538-547) satırı anında ekler. Yeni `PdfDocumentDescriptor` içinde `pages` alanı 0 ile başlar (PdfDocumentDescriptor.java:54).
2. **Pages hücresi 0'ı boş çizer:** Sütun `data.descriptor().pages()` observable'ına bağlıdır (IntColumn.java:45); `getTextValue`, değer `null`/`<=0` iken boş string döner (IntColumn.java:49-54).
3. **Ayrıştırma tek arka plan iş parçacığında sıraya alınır:** `PdfLoadController.request` yüklemeyi uygulama genelinde tek bir `Executors.newSingleThreadExecutor()` kuyruğuna bırakır (PdfLoadController.java:56, 76-80); tüm araçların tüm yükleme istekleri (sürükle-bırak, CSV listesi, workspace geri yükleme dahil) bu sıraya girer.
4. **Sayfa sayısı ancak parse bitince gelir:** `DefaultPdfLoadService.load` dosyayı SAMBox ile tamamen parse eder (DefaultPdfLoadService.java:80-82); süresi dosya boyutuna, şifrelemeye ve diske bağlıdır. Ardından `DefaultSAMBoxLoader.accept` `descriptor.pages(document.getNumberOfPages())` yazar (DefaultSAMBoxLoader.java:43); `ObservableAtomicReference.set` dinleyicileri tetikler (ObservableAtomicReference.java:44-47) ve sütun o anda dolar.

Gecikmeyi büyüten etkenler: aynı anda çok dosya eklemek (tek iş parçacığı sıraya alır), büyük/şifreli PDF'ler, yavaş disk, kuyruğu meşgul eden başka bir yükleme. Merge pane'i zaten yükleme durumunu gösteren `LoadingColumn` içerir (MergeSelectionPane.java:50); "sonra doluyor" anı LOADING→LOADED sonrası pages değerinin gelmesidir. Yan not: statusler `Platform.runLater` ile FX iş parçacığına taşınırken (DefaultPdfLoadService.java:99-101) `pages(...)` arka plandan yayınlanır — çalışan ama JavaFX iş parçacığı kuralına teknik olarak aykırı bir detay.

## İsteğe bağlı iyileştirme planı
1. `DefaultPdfLoadService.load` içinde `consumer.accept(document, current)` çağrısını `Platform.runLater` ile FX iş parçacığına taşıyarak `pages`/metadata güncellemelerinin statuslerde olduğu gibi FX iş parçacığında yayınlanması (DefaultPdfLoadService.java:83).
2. Algılanan gecikme için ek bir değişiklik gerekmiyor: mevcut `LoadingColumn` göstergesi yükleme sürecini zaten yansıtıyor.

## Doğrulama
Kod değişikliği yapılmadı; zincir SelectionTableToolbar → SelectionTable → PdfLoadController → DefaultPdfLoadService → DefaultSAMBoxLoader → IntColumn dosyaları okunarak doğrulandı.