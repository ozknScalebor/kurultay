Merge aracının ilgili kodunu inceleyip neden gecikme olduğunu araştırıyorum.

`IntColumn.PAGES` sütununun nasıl doldurulduğunu bulmam gerekiyor. İlgili bileşenleri arıyorum.

Şimdi PDF yükleme zincirini inceleyeyim: `DefaultSAMBoxLoader`, `PdfLoadService` ve seçim tablosunun dosya ekleme olayına tepkisi.

Yükleme sürecinin nasıl tetiklendiğini görmek için seçim tablosunu ve `PdfLoadController`'ı inceliyorum.

Şimdi `SelectionTable`'ın dosya eklendiğinde ne yaptığına ve `PdfDocumentDescriptor`'ın sayfa özelliğine bakıyorum.

`SelectionTable`'ın ilgili bölümlerini okuyorum.

`IntColumn`'ın sayfa değerini nasıl gösterdiğine bakıyorum (boş gösterim koşulu için).

Kullanıcının üzerinde çalıştığı dosyada (`MergeSelectionPane.java`) yerel bir değişiklik var — bunun soruyla ilgili olup olmadığını kontrol ediyorum.

Bu gecikme bir hata değil, tasarımın doğal sonucu: sayfa sayısı ancak PDF ayrıştırıldığında öğrenilebiliyor ve bu ayrıştırma UI'ı bloklamamak için bilinçli olarak arka planda yapılıyor. Akış şöyle:

## Akış

1. **Satır hemen eklenir, sayfa sayısı henüz yok.** Dosya eklenince `PdfLoadRequest` olayı yayınlanır ve `SelectionTable.onLoadDocumentsRequest` satırı anında tabloya ekler (`SelectionTable.java:539`). Ama `PdfDocumentDescriptor` içindeki `pages` özelliği `0` ile başlar (`PdfDocumentDescriptor.java:54`) ve `IntColumn.PAGES` değeri 0 veya altındaysa **boş string** gösterir (`IntColumn.java:47-51` — `if (item != null && item > 0)`). Yani boş görünmesi "henüz yüklenmedi" demek.

2. **Yükleme arka plana kuyruğa alınır.** Aynı olay `PdfLoadController`'a düşer; her dosyanın durumu `REQUESTED` yapılır ve gerçek iş, **tek iş parçacıklı** bir executor'a verilir (`PdfLoadController.java:47` — `Executors.newSingleThreadExecutor()`, `request` metodu 84-87. satırlar).

3. **PDF baştan sona ayrıştırılır.** `DefaultPdfLoadService.load`, arka plan thread'inde dosyayı SAMBox ile parse eder: `PDFParser.parse(new BufferedSeekableSource(new FileChannelSeekableSource(...)), ...)` (`DefaultPdfLoadService.java:75-77`). Bu, sayfa sayısının geldiği asıl maliyetli adım.

4. **Sütun otomatik dolar.** Ayrıştırma bitince `DefaultSAMBoxLoader` `descriptor.pages(document.getNumberOfPages())` çağırır (`DefaultSAMBoxLoader.java:43`). `pages()` gözlemlenebilir (observable) bir özellik olduğu için tablo hücresi kendiliğinden güncellenir ve değer > 0 olduğundan sayı görünür hale gelir.

## Gecikmeyi uzatan etkenler

- **Sıralı, tek thread'li yükleme kuyruğu:** Aynı anda çok dosya eklediyseniz (veya başka bir araçtan kuyrukta bekleyen yükleme varsa) sizinkiler sırayı bekler.
- **Büyük/karmaşık PDF'ler, yavaş disk veya ağ sürücüsü:** `PDFParser.parse` belgenin xref ve sayfa ağacını okur; maliyet dosya boyutu ve disk hızıyla doğru orantılı.
- **Şifreli dosyalar:** Şifre çözme gerektiren belgeler daha yavaş yüklenir; şifresiz şifreli belgeler `ENCRYPTED` durumuna düşer ve sayfa sayısı hiç gelmez.
- **FX thread'i meşgulse:** Durum geçişleri (`LOADING` → `LOADED`) `Platform.runLater` ile UI thread'ine ertelenir (`DefaultPdfLoadService.java:96-98`); UI yoğunken görsel güncelleme biraz daha gecikebilir.

Not: `MergeSelectionPane.java`'daki yerel değişikliğiniz (SIZE ve LAST_MODIFIED sütunlarının kaldırılması) bu davranışla ilgisiz — Pages sütununun dolma mantığı ortak `SelectionTable`/yükleme servislerinde yaşıyor.