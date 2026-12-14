## Kısa cevap

Bu tasarım gereği böyle çalışıyor: **sayfa sayısı dosya eklenirken değil, arka planda asenkron olarak hesaplanıyor.** Satır tabloya hemen ekleniyor ama sayfa sayısı ancak PDF tamamen ayrıştırıldığında (parse) dolduruluyor. Boşluk da bilinçli: değer henüz bilinmediği için sütun `0` yerine boş gösteriliyor.

## Kodda akış

1. **Dosya eklenir eklenmez satır oluşur** – `SelectionTable.onLoadDocumentsRequest` (`pdfsam-ui-components/.../selection/multiple/SelectionTable.java`) `PdfLoadRequest`'i alır ve satırı tabloya anında ekler, olayı sonra tekrar yayınlar. Satırın arkasındaki `PdfDocumentDescriptor` içindeki `pages` başlangıçta `0` (`PdfDocumentDescriptor.java`, satır 54).

2. **Yükleme tek arka plan iş parçacığında sıraya girer** – `PdfLoadController` (`pdfsam-service/.../pdf/PdfLoadController.java`) isteği `Executors.newSingleThreadExecutor()` ile kuyruğa alır. Durum `REQUESTED` → `LOADING` olur.

3. **Sayfa sayısı ancak PDF parse edilince bulunur** – `DefaultPdfLoadService.load` her dosyayı SAMBox ile tamamen açar:
   ```java
   try (PDDocument document = PDFParser.parse(
           new BufferedSeekableSource(new FileChannelSeekableSource(current.getFile())), ...))
   ```
   Ardından `DefaultSAMBoxLoader.accept` içinde `descriptor.pages(document.getNumberOfPages())` çağrılır ve durum `Platform.runLater` ile FX thread'inde `LOADED`'a geçer.

4. **Sütun bu property'ye bağlıdır** – Merge tablosundaki "Pages" sütunu `IntColumn.PAGES` (`MergeSelectionPane.java`'da tanımlı) doğrudan `descriptor.pages()` observable'ına bağlanır. `getTextValue`, değer `> 0` olmadığı sürece boş string döndürür — bu yüzden dolana kadar sütun boş görünür. Değer gelince property değişir ve hücre otomatik güncellenir. "Selected pages" sütunu ve alt toplam etiketi de aynı property'yi dinlediği için hepsi birlikte dolar.

## Gecikmeyi ne uzatır?

- **Tek iş parçacıklı sıralı kuyruk:** Aynı anda çok dosya eklerseniz her dosya sırayla, bir önceki bittikten sonra yüklenir; sonraki satırlar boş bekler.
- **Dosyanın kendisi:** Sayfa sayısını bilmek için xref ve sayfa ağacının okunması gerekir; büyük dosyalar, bozuk/optimizasyon gerektiren PDF'ler daha uzun sürer.
- **Yavaş disk:** Ağ sürücüsü, USB disk veya anlık antivirüs taraması parse süresini uzatır.
- **Şifreli dosya:** Parola gerekirse akış `ENCRYPTED` durumunda durur; parola girilip çözülene kadar sayfa sayısı hiç gelmez.

Arka planda beklerken ilk sütundaki (LoadingColumn) dönen durum ikonu bu asenkron yükleme göstergesidir; dolunca yeşile döner. Yani bir hata değil, UI'yı bloklamamak için bilinçli bir asenkron yükleme davranışı.