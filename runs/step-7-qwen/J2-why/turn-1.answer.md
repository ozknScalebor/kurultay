Merge aracındaki dosya ekleme ve Pages sütunu doldurma mantığını inceleyeyim.

Şimdi dosya eklendiğinde yükleme isteğinin nasıl tetiklendiğine bakayım:

Bunun nedeni bir hata değil, uygulamanın bilinçli bir tasarımı: **sayfa sayısı, PDF dosyası arka planda asenkron olarak çözümlenene kadar (parse edilene kadar) bilinmiyor**. Akış şöyle işliyor:

## Akış

1. **Satır hemen eklenir, sayfa bilgisi henüz yok.** Merge tablosuna dosya eklendiğinde (sürükle-bırak, "Add" düğmesi vs.) `SelectionTable.onLoadDocumentsRequest` satırları anında tabloya ekler ve bir `PdfLoadRequest` olayı yayınlar (`SelectionTable.java:539-555`).

2. **`Pages` sütunu boş başlar.** `IntColumn.PAGES` değeri `descriptor().pages()`'a bağlıdır ve `PdfDocumentDescriptor` içindeki `pages` başlangıç değeri **0**'dır (`PdfDocumentDescriptor.java:54`). Sütun, değer `> 0` olmadığı sürece bilinçli olarak **boş** gösterir (`IntColumn.java:48-53` — `item > 0` değilse `StringUtils.EMPTY` döner).

3. **Asıl iş arka planda olur.** `PdfLoadController`, `PdfLoadRequest` olaylarını **tek iş parçacıklı bir executor'a** kuyruklar (`Executors.newSingleThreadExecutor()`, `PdfLoadController.java:58,87-89`). Sırası gelince SAMBox ile dosya `PDFParser.parse(...)` ile tam olarak çözümlenir (`DefaultPdfLoadService.java:97-100`), ardından `DefaultSAMBoxLoader` `descriptor.pages(document.getNumberOfPages())` ile sayfa sayısını set eder (`DefaultSAMBoxLoader.java:44`).

4. **Sütun o anda dolar.** `pages` set edilince listener tetiklenir (satırın `selectedPages` hesabı da `SelectionTableRowData.java:51`'de güncellenir) ve JavaFX tablosu hücreyi yeniler.

## Gecikmeyi uzatan etkenler

- **Tek iş parçacıklı yükleme:** Tüm dosyalar **sırayla** parse edilir. Çok dosya eklediyseniz veya büyük bir PDF öncekisiz bekleyen bir dosyanız varsa, sonraki dosyaların `Pages`'ı öncekilerin yüklemesi bitene kadar boş kalır.
- **Tam çözümleme maliyeti:** Sayfa sayısını okumak için dosyanın yapısı (xref, nesne akışları vs.) parse edilir; büyük ve karmaşık PDF'lerde bu I/O + CPU zamanı alır.
- **Disk hızı / antivirüs / ağ sürücüsü:** Dosya ağ paylaşımındaysa veya antivirüs taraması yapıyorsa okuma yavaşlar.
- **Şifreli PDF:** Şifre girilene kadar yükleme `ENCRYPTED` durumunda kalır ve sayfa sayısı hiç dolmaz (`DefaultPdfLoadService.java:101-104`); bu durumda yanındaki status sütununda kilit simgesi görürsünüz.

Yani tablo UI iş parçacığını bloklamamak için dosyayı hemen gösterip sayfa sayısını "sonra" dolduruyor; kısa bir boşluk normal davranıştır. Sadece boşluk çok uzun sürüyorsa (büyük/karmaşık dosya, çok sayıda dosya, yavaş disk veya şifreli PDF) kalıcı hale gelir.