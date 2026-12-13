Normal bir davranış; sayfa sayısı dosya tamamen ayrıştırıldıktan sonra asenkron olarak dolduruluyor:

1. Satır tabloya **hemen** eklenir, ama `PdfDocumentDescriptor.pages` 0 ile başlar ve 0 boş gösterilir (`pdfsam-model\...\PdfDocumentDescriptor.java:54`, `pdfsam-ui-components\...\IntColumn.java:50`).
2. `PdfLoadRequest` olayı `PdfLoadController`'a gider; yüklemeler **tek iş parçacıklı** bir executor'da sıraya alınır (`pdfsam-service\...\PdfLoadController.java:56`). Aynı anda çok dosya eklediyseniz sıranız ötekilerin arkasında bekler.
3. Servis dosyayı SAMBox ile **sonuna kadar parse eder** (`DefaultPdfLoadService.java:80`) — süre dosya boyutu, disk hızı (ağ sürücüsü çok yavaşlatır) ve PDF karmaşıklığına (bozuk xref yeniden inşası, şifreli dosya) göre uzar.
4. Parse bitince `DefaultSAMBoxLoader.accept` içinde `descriptor.pages(document.getNumberOfPages())` çağrılır (`DefaultSAMBoxLoader.java:43`), observable tetiklenir ve hücre dolar.

Yani gecikme = yük kuyruğu bekleme + tüm PDF'in ayrıştırılması. Hata olursa (`WITH_ERRORS`) sütun boş kalır; log'da "An error occurred loading the document" satırına bakabilirsiniz.