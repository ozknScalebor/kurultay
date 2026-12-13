Kısa cevap: Sayfa sayısı, PDF arka planda yüklenip tamamen çözümlenene kadar bilinmiyor; sütun bu yüzden önce boş görünüyor, yükleme bitince doluyor.

Akış şöyle işliyor:

1. **Satır hemen eklenir ama sayfa sayısı henüz yok**: PDF tabloya eklendiğinde `PdfDocumentDescriptor` oluşturulur ve `pages` özelliği `0` ile başlar (`PdfDocumentDescriptor.java:54`). Satır `SelectionTable.onLoadDocumentsRequest` ile anında listeye girer (`SelectionTable.java:539-554`) ve ardından `PdfLoadRequest` yayınlanır.

2. **Yükleme asenkron ve tek sıralı kuyrukta**: `PdfLoadController` isteği tek iş parçacıklı bir executor'a kuyruklar (`PdfLoadController.java:56,79`). Yani aynı anda birden fazla dosya eklediyseniz veya başka bir yükleme sürüyorsa, sıranız onların bitmesini bekler.

3. **Sayfa sayısı tam parse sonrası set edilir**: `DefaultPdfLoadService.load` belgeyi SAMBox ile baştan sona çözer (`PDFParser.parse`, `DefaultPdfLoadService.java:80-82`), bu da büyük/yoğun PDF'lerde zaman alabilir. Ancak sonrasında `DefaultSAMBoxLoader.accept` çağrısı `descriptor.pages(document.getNumberOfPages())` ile değeri doldurur (`DefaultSAMBoxLoader.java:43`).

4. **0 iken sütun bilinçli olarak boş gösterilir**: `IntColumn.PAGES.getTextValue`, değer `0` veya null ise boş string döndürür (`IntColumn.java:49-54`), hücre dolana kadar boş kalır. Yükleme sürerken durum sütunundaki dönen spinner da bunu gösterir (`LoadingColumn.java`).

Yani "boş kalma süresi" = dosyanın çözümlenme süresi + kuyrukta öne bekleyen diğer yüklemelerin süresi. Büyük dosyalar, ağ/USB sürücüsündeki dosyalar veya arka arkaya eklenen çok sayıda dosya bu süreyi uzatır.