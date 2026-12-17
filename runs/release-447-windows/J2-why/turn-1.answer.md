Bu beklemenin nedeni, sayfa sayısının dosya eklenirken değil, arka planda PDF ayrıştırması (parse) tamamlandığında bilinmesi. Akış şöyle işliyor:

1. **Satır hemen eklenir, yükleme isteği arka plana gider:** Dosya eklendiğinde `PdfLoadRequest` yayınlanır (`SelectionTable.java:539-554`). Bu istek `PdfLoadController` tarafından **tek iş parçacıklı (single-thread) bir executor** kuyruğuna alınır (`PdfLoadController.java:56,79`).
2. **Yükleme sırayla ve asenkron yapılır:** `DefaultPdfLoadService.load`, her dosyayı SAMBox ile tamamen ayrıştırır (`PDFParser.parse`, `DefaultPdfLoadService.java:80-82`) ve bitince `DefaultSAMBoxLoader` descriptor'a sayfa sayısını yazar: `descriptor.pages(document.getNumberOfPages())` (`DefaultSAMBoxLoader.java:43`).
3. **Sütun bu özelliğe bağlı:** Pages sütunu (`IntColumn.PAGES`) doğrudan `descriptor.pages()` özelliğini okur (`IntColumn.java:45`) ve değer 0 veya daha küçükse **boş** gösterir (`IntColumn.java:49-54`). Descriptor başlangıçta `pages = 0` ile oluşur (`PdfDocumentDescriptor.java:54`). Ayrıştırma bitip özellik değişince hücre doluyor.

Yani gecikmenin muhtemel sebepleri:
- PDF'in tam olarak parse edilmesi zaman alıyor (büyük/karmaşık dosyalar, yavaş disk veya ağ sürücüsü).
- Yükleyici tek iş parçacıklı olduğu için dosyalar **sırayla** yükleniyor; aynı anda çok dosya eklediyseniz ya da önceki bir yükleme sürüyorsa sonraki dosyalar kuyrukta bekler.
- Bu sırada satır zaten ekli olduğundan sayfa sayısı "sonra" dolmuş görünür; beklerken Loading sütunundaki durum göstergesi (spinner) ilerlemeyi belirtir.

Kısacası bir hata değil, tasarım gereği asenkron yükleme: UI donmasın diye sayfa sayısı arka planda hesaplanıp geldiğinde sütuna yazılıyor.