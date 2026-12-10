## Bulgu

Merge aracında Pages sütununun gecikmeli dolması bir hata değil, tasarımı gereği **asenkron belge yükleme** sürecinin görünümü:

1. Dosya eklenince satır anında tabloya düşer (`SelectionTable.onLoadDocumentsRequest`, SelectionTable.java:539-554) ama `PdfDocumentDescriptor.pages` varsayılan **0** ile başlar (PdfDocumentDescriptor.java:54). `IntColumn.PAGES` değeri ≤ 0 iken bilinçli olarak boş metin basar (IntColumn.java:49-54).
2. `PdfLoadRequest` olayını `PdfLoadController` yakalar ve yüklemeyi **tek iş parçacıklı** executor'a kuyruklar (`Executors.newSingleThreadExecutor()`, PdfLoadController.java:56, 76-80) — tüm uygulamada yüklemeler sıraya girer.
3. `DefaultPdfLoadService.load`, dosyayı SAMBox ile **tam olarak parse eder** (`PDFParser.parse(...)`, DefaultPdfLoadService.java:76-90); büyük PDF'lerde bu saniyeler sürebilir.
4. Parse bitince `DefaultSAMBoxLoader.accept` `descriptor.pages(document.getNumberOfPages())` ile değeri set eder (DefaultSAMBoxLoader.java:43) ve hücre bir sonraki FX pulse'unda dolar; status `Platform.runLater` ile LOADED'a taşınır (DefaultPdfLoadService.java:99-101).

Gecikmeyi büyüten etkenler: tek yükleme thread'i (serileştirme), tablo için gerekli olmasına rağmen tam belge parse'ı ve önbellek olmaması.

Kod değişikliği yapılmadı (status: no_change); istenirse hafifletme seçenekleri plan bölümünde: executor'ın küçük bir thread havuzuna çevrilmesi, yükleme sırasında hücrede "…" gösterilmesi, trailer'dan hafif sayfa sayısı okuma (riskli, ayrı görev).