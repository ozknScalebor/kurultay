Satır tabloya hemen ekleniyor ama sayfa sayısı ancak PDF arka planda ayrıştırıldıktan sonra biliniyor. Akış şu şekilde:

1. Dosya eklenince satır anında tabloya düşüyor (`SelectionTable.onLoadDocumentsRequest`, önceliği `Integer.MIN_VALUE` — pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\SelectionTable.java:538). Bu noktada `pages` özelliği hâlâ 0.
2. Asıl yükleme `PdfLoadController` içinde **tek iş parçacıklı bir executor** ile arka planda kuyruğa alınıyor (pdfsam-service\src\main\java\org\pdfsam\service\pdf\PdfLoadController.java:56).
3. `DefaultPdfLoadService.load`, dosyayı SAMBox ile tamamen parse ediyor (`PDFParser.parse`) ve `DefaultSAMBoxLoader` sayfa sayısını `descriptor.pages(document.getNumberOfPages())` ile dolduruyor (pdfsam-service\src\main\java\org\pdfsam\service\pdf\DefaultSAMBoxLoader.java:43).
4. Bu özellik değişince Pages sütunu (`IntColumn` → `descriptor.pages()`) güncelleniyor.

Yani gecikmenin nedenleri:
- Sayfa sayısı ancak belge okunduktan sonra elde edilebildiği için işlem asenkron; tablo hemen dolmaz.
- Executor tek iş parçacıklı olduğundan aynı anda çok dosya eklerseniz hepsi sırayla işlenir, sonraki dosyalar kuyrukta bekler.
- Büyük/parolalı/karmaşık PDF'lerin veya ağ sürücüsündeki yavaş disklerin parse süresi gecikmeyi uzatır.

Bir hata değil, tasarım gereği beklenen davranış; dosya yüklenene kadar satırın "yükleniyor" durumu göstermesi (`loadingStatus`) bu boşluğun görsel karşılığıdır.