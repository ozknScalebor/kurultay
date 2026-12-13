Kısa cevap: sayfa sayısı tabloya eklendiği anda yok; arka planda PDF'in tamamı ayrıştırıldıktan sonra set ediliyor.

Akış şöyle:

1. Dosya tabloya hemen eklenir ama satırın `descriptor.pages()` özelliği başlangıçta 0'dır ve 0 iken hücre boş gösterilir (`IntColumn.PAGES.getTextValue` – pdfsam-ui-components/.../IntColumn.java:49-54).
2. `SelectionTable.onLoadDocumentsRequest` sadece `PdfLoadRequest` yayınlar (SelectionTable.java:539-554); asıl yükleme `PdfLoadController` içinde **tek iş parçacıklı** bir executor'a kuyruğa alınır (`Executors.newSingleThreadExecutor()` – PdfLoadController.java:56,76-80).
3. O arka planda `DefaultPdfLoadService.load()` her PDF'i SAMBox ile tamamen parse eder (DefaultPdfLoadService.java:80-83) ve ancak sonra `DefaultSAMBoxLoader` `descriptor.pages(document.getNumberOfPages())` ile sayfa sayısını günceller (DefaultSAMBoxLoader.java:43). Bu property değişince UI doluyor.

Yani gecikmenin nedenleri:
- PDF'in tamamen ayrıştırılması (büyük/yoğun dosyalarda yavaş),
- Executor tek thread'li ve sıralı olduğu için, aynı anda eklenen çok sayıda dosya varsa her dosya öncekinin bitmesini bekler.