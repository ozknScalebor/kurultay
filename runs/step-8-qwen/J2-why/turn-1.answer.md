Merge aracındaki "Pages" sütununun nasıl doldurulduğunu kodda inceleyeyim.

Yükleme servisini ve kontrolcüyü okuyayım — asenkron akışı doğrulamak için.

Son bir parça: `pages` değerini aslında hangi loader dolduruyor, onu bulayım.

Nedenini buldum; bu davranış kodda bilinçli olarak böyle tasarlanmış. Zincir şöyle işliyor:

## Nedeni: sayfa sayısı arka planda asenkron yükleniyor

1. **Dosya eklendiğinde satır boş başlıyor.** Merge aracının seçim tablosundaki "Selected pages" sütunu (`SelectedPagesColumn`) `SelectionTableRowData.selectedPages` özelliğine bağlı (`pdfsam-ui-components\...\selection\multiple\SelectedPagesColumn.java`). Bu değer, `descriptor.pages()` dinleyicisi üzerinden hesaplanıyor (`SelectionTableRowData.java:47-48`), ancak descriptor oluşturulduğunda `pages` başlangıç değeri **0** (`pdfsam-model\...\PdfDocumentDescriptor.java:57`).

2. **Yükleme isteği arka plandaki tek iş parçacıklı (single-thread) bir kuyruğa gidiyor.** Dosya ekleme bir `PdfLoadRequest` yayımlıyor; `PdfLoadController` bunu alıp `Executors.newSingleThreadExecutor()` üzerinde çalıştırıyor (`pdfsam-service\...\PdfLoadController.java:53, 79-80`). Yani PDF çözümlemesi UI iş parçacığını bloklamasın diye bilerek arka plana atılmış.

3. **Sayfa sayısı ancak PDF'in tamamı ayrıştırıldıktan (parse) sonra biliniyor.** `DefaultPdfLoadService.load()` dosyayı SAMBox ile senkron olarak açıyor (`PDFParser.parse(...)`) ve bitince `DefaultSAMBoxLoader` gerçek değeri yazıyor: `descriptor.pages(document.getNumberOfPages())` (`pdfsam-service\...\DefaultSAMBoxLoader.java:43`). Sütun bu değişiklik listener'ı tetiklenince doluyor.

Yani **Pages sütununun bir süre boş kalması "hata" değil, tasarım**: sayfa sayısı, PDF'in sayfa ağacı diski­den okunup ayrıştırılana kadar bilinmiyor.

## Süreyi uzatan etkenler

- **Tek iş parçacıklı kuyruk:** Aynı anda birden fazla dosya eklerseniz veya önceki bir yükleme sürüyorsa, sonraki dosyalar sıraya girer ve bekler.
- **Dosya boyutu / disk hızı:** Büyük PDF'lerde `PDFParser.parse` daha uzun sürer.
- **Şifreli veya bozuk dosyalar:** Şifreliler `ENCRYPTED` durumuna düşer (şifre istenene kadar sayfa sayısı dolmaz), hatalılar `WITH_ERRORS` durumuna düşer — bu iki durumda da sütun hiç dolmayabilir. Durum göstergesi tablonun en solundaki küçük simge sütununda (`LoadingColumn`) görünür.

Boş kalma birkaç saniyeyse normal akış; hiç dolmuyorsa o satırdaki durum simgesine bakmak faydalı olur (şifre/hata durumlarında ilgili simge tıklanabilir durumdadır).