## Finding
Pages sütununun geç dolmasının nedeni belirlendi; kod değişikliği gerekmedi (no_change).

**Mekanisma (dosya:satır ile doğrulandı):**
1. Merge'de "Add"/sürükle-bırak `PdfLoadRequest` yayınlar (`SelectionTableToolbar.java:97-106`); `SelectionTable.onLoadDocumentsRequest` (`SelectionTable.java:538-554`) satırları tabloya **anında** ekler ve olayı `PdfLoadController`'a iletir.
2. `PdfLoadController.request` (`PdfLoadController.java:75-80`) descriptor'ları REQUESTED yapıp yüklemeyi **tek thread'li, tüm araçlarla paylaşılan** bir executor'a bırakır (`Executors.newSingleThreadExecutor()`, `PdfLoadController.java:56`) — dosyalar sırayla, kuyruktaki diğer yüklemelerden sonra yüklenir.
3. `DefaultPdfLoadService.load` (`DefaultPdfLoadService.java:76-91`) her dosyayı SAMBox `PDFParser.parse` ile tam parse eder; sayfa sayısı ancak bundan sonra `DefaultSAMBoxLoader.accept` içinde `descriptor.pages(document.getNumberOfPages())` ile set edilir (`DefaultSAMBoxLoader.java:43`).
4. UI tarafında Pages sütunu `descriptor.pages()` observable'ına bağlıdır (`IntColumn.java:44-46`); değer 0 ile başlar (`PdfDocumentDescriptor.java:54`) ve `IntColumn.PAGES.getTextValue` 0'ı boş string olarak çizer (`IntColumn.java:49-54`). Bu arada Loading sütunu REQUESTED → LOADING → LOADED ikonlarını gösterir (`DefaultPdfLoadService.java:79-101`).

**Sonuç:** Hata değil, tasarım gereği asenkron yükleme. "Boş kalma süresi" = dosyanın parse süresi + tek-thread executor'daki kuyruk bekleme süresi; dosya sayısı/boyutuyla artar. Aynı dosya tekrar eklendiğinde yeni descriptor yaratılıp yeniden parse edilir.

Ek gözlem: `pages` arka plan thread'inden `Platform.runLater` olmadan set ediliyor (`DefaultSAMBoxLoader.java:43`; statü güncellemeleri ise `Platform.runLater` ile, `DefaultPdfLoadService.java:99-101`) — bugün sorunsuz ama FX-thread disiplinine aykırı.

**İsteğe bağlı iyileştirmeler:** paralel yükleme (küçük thread pool), Pages hücresinde LOADED olana kadar placeholder gösterme, dosya yolu bazlı descriptor yeniden kullanımı.

Doğrulama: yalnızca okuma araçlarıyla yukarıdaki zincir kaynak koddan izlendi; build/test çalıştırılmadı çünkü hiçbir dosya değiştirilmedi.