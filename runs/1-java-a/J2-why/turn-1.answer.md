## Bulgu

Sorun bir hata değil; "Pages sütununun boş kalması" PDF'in arka planda ayrıştırılma süresidir. Zincir:

1. **Satır anında eklenir, sayfa sayısı henüz yok.** "Add" düğmesi / sürükle-bırak yeni bir `PdfDocumentDescriptor` üretir (`pages` observable'ı **0** ile başlar — `pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java:54`) ve `PdfLoadRequest` yayınlar (`SelectionTableToolbar.java:101-104`, `SelectionTable.java:538-553`). Satır hemen eklenir; ad/boyut gibi sütunlar dosya sisteminden geldiği için anında dolar.
2. **Yükleme tek iş parçacıklı kuyrukta.** `PdfLoadController` isteği `Executors.newSingleThreadExecutor()` ile sıraya alır (`pdfsam-service/.../PdfLoadController.java:56,75-80`).
3. **Sayfa sayısı ancak tam parse ile bulunur.** `DefaultPdfLoadService.load` her belgeyi SAMBox `PDFParser.parse` ile **tam ve sırayla** açar (`DefaultPdfLoadService.java:76-95`); ancak sonra `DefaultSAMBoxLoader.accept` `descriptor.pages(document.getNumberOfPages())` çağırır (`DefaultSAMBoxLoader.java:43`) — grep ile başka hiçbir yerin `pages()` set etmediği doğrulandı.
4. **Hücre 0'ı boş çizer.** Merge tablosunun `IntColumn.PAGES` sütunu `descriptor().pages()`'e bağlıdır; `getTextValue` 0/null için `StringUtils.EMPTY` döner (`pdfsam-ui-components/.../IntColumn.java:44-54`). Değer loader thread'inde set edilip sinyallenir (`ObservableAtomicReference.java:44-47`), durumlar `Platform.runLater` ile FX'e taşınır (`DefaultPdfLoadService.java:99-101`).

Gecikmeyi uzatan etkenler: büyük/şifreli PDF'ler, çok dosyalı toplu eklemeler (tek thread'de sıralı parse) ve kuyrukta önde bekleyen başka yükleme.

## Önerilen iyileştirme (plan)

Davranış (asenkron yükleme) doğru; tek eksik, yüklenirken hücrenin "boş" görünmesi.

1. `IntColumn.PAGES.getObservableValue` (IntColumn.java:44): observable'ı `data.descriptor().loadingStatus()` ile birleştiren bir binding'e sar; REQUESTED/LOADING durumunda `Integer.MIN_VALUE` gibi bir "yükleniyor" sentinel'i, LOADED sonrası gerçek sayıyı döndürsün.
2. `getTextValue` ve `cellFactory().onUpdateItem` (aynı dosya): sentinel için "…"/i18n metni, 0/null için mevcut boş davranış korunsun. `comparator()`/`prefWidth()` ve `SelectedPagesColumn`/`SelectionTableRowData` etkilenmez (bunlar `descriptor.pages()`'i doğrudan okur).

Kontroller: `IntegerColumnTest`'e sentinel→"…" ve 0→boş vakalarını pin'leyen test; `mvn -DskipTests verify` + headless `xvfb-run mvn ... verify`.

Riskler: `IntColumn.PAGES` ortak bileşen olduğu için değişiklik merge dışındaki araçları (simple-split, extract, split-by-bookmarks) da etkiler — onay gerektirir. Performans iyileştirmesi (paralel executor veya hafif sayfa sayımı) daha geniş kapsamlıdır ve bu plana dahil edilmedi.

Kod değişikliği yapılmadı: istek "neden oluyor" sorusudur; neden yukarıda dosya:satır referanslarıyla açıklanmıştır.