## Finding

Bu bir hata değil, tasarım gereği **asenkron yükleme**: Merge aracında PDF eklendiğinde satır tabloya anında eklenir ama "Pages" değeri, dosya arka planda SAMBox ile tamamen parse edilene kadar bilinmez. Zincir:

1. Sürükle-bırak → `SelectionTable` `FilesDroppedEvent` yayınlar (SelectionTable.java:527) → `FilesDropController.request` `PdfLoadRequest` üretir (pdfsam-gui/FilesDropController.java:112-119) → `SelectionTable.onLoadDocumentsRequest` satırı hemen ekler (SelectionTable.java:538-554).
2. `PdfDocumentDescriptor.pages` başlangıç değeri 0 (PdfDocumentDescriptor.java:54) ve `IntColumn.PAGES.getTextValue` değeri `null`/`<=0` iken bilinçli olarak boş string döner (IntColumn.java:49-54) → hücre boş görünür.
3. `PdfLoadController` yüklemeyi `Executors.newSingleThreadExecutor()` üzerinden sırayla işletir (PdfLoadController.java:56,75-80); tüm araçların istekleri tek sırada, belgeler art arda parse edilir.
4. `DefaultPdfLoadService.load` her dosyayı `PDFParser.parse(...)` ile açar (DefaultPdfLoadService.java:80-82); Merge aracı `RequiredPdfData.DEFAULT` istediğinden (Tool.java:55-56) `DefaultSAMBoxLoader.accept` çalışır ve sayfa sayısı ancak o anda set edilir: `descriptor.pages(document.getNumberOfPages())` (DefaultSAMBoxLoader.java:43). Durum geçişleri ayrıca `Platform.runLater` ile FX thread'ine taşınır (DefaultPdfLoadService.java:99-101).

Yani bekleme; (a) sayfa bilgisinin parse sonunda gelmesi, (b) tek iş parçacıklı sıralı yükleme sırası ve (c) SAMBox parse maliyetinden (dosya boyutu/karmaşıklığıyla orantılı) kaynaklanıyor. Çok/büyük dosya eklemek beklemeyi uzatır.

Soru bir "neden" sorusu olduğu için kod değişikliği yapılmadı; olası iyileştirmeler (sınırlı bir thread havuzu, LOADING durumunda hücre yer tutucusu) plan olarak raporda verildi. Doğrulama: `PdfLoadControllerTest`, `SAMBoxPdfLoadServiceTest`, `MergeSelectionPaneTest` mevcut davranışı kapsıyor; derleme doğrulaması gerekmedi (salt okunur inceleme).