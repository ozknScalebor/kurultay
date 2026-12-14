Nedeni: sayfa sayısı, PDF dosyası arka planda tam olarak ayrıştırılana (parse) kadar bilinmiyor. Akış şöyle:

1. Dosya eklenince satır hemen ekleniyor; Pages hücresi `PdfDocumentDescriptor.pages()` özelliğine bağlı ve başlangıç değeri 0 (pdfsam-model\src\main\java\org\pdfsam\model\pdf\PdfDocumentDescriptor.java:54). `IntColumn.PAGES` ise değeri 0 veya negatifse boş metin gösteriyor (pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\IntColumn.java:50) – bu yüzden kolon önce boş kalıyor.

2. Tablo bir `PdfLoadRequest` yayınlayınca `PdfLoadController` yüklemeyi **tek thread'lik** bir executor'da arka planda çalıştırıyor (pdfsam-service\src\main\java\org\pdfsam\service\pdf\PdfLoadController.java:56-79). UI donmasın diye yükleme asenkron; üstelik sıralı olduğu için hemen önce eklenen başka bir PDF varsa yüklenmesi bitene kadar sıra bekliyor.

3. `DefaultPdfLoadService`, dosyayı SAMBox ile baştan sona parse ediyor (`PDFParser.parse`), sonra `DefaultSAMBoxLoader` sayfa sayısını `descriptor.pages(document.getNumberOfPages())` ile set ediyor (pdfsam-service\src\main\java\org\pdfsam\service\pdf\DefaultSAMBoxLoader.java:43). Bu an property değişince Pages hücresi dolduğu değeri gösteriyor.

Yani boşluk süresi = PDF'in diskten okunup parse edilme süresi (büyük/ışır hızında olmayan dosyalar ve kuyrukta bekleyen diğer yüklemeler bu süreyi uzatır). Bu sırada satır `LOADING` durumundadır ve LoadingColumn'daki spinner bunu gösterir; normal, hata değil.