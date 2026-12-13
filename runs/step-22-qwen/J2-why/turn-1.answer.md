Merge aracının koduna bakıp Pages sütununun nasıl doldurulduğunu inceleyeyim.

Pages sütununun nasıl/nereden doldurulduğunu görmek için seçim panesi ve ilgili servis koduna bakayım.

Şimdi `pages` bilgisinin ne zaman/nereden yüklendiğine bakayım — `PdfDocumentDescriptor` ve yükleme servisi.

Şimdi yükleme servisi `PdfLoadService`'e ve `LoadingColumn`'a bakayım.

Kod zinciri net; son olarak working tree'deki `MergeSelectionPane.java` üzerinde bir değişiklik var, onu da hızlıca kontrol edeyim.

Buldum; bu gecikme kasıtlı bir asenkron tasarım. Zincir şöyle işliyor:

## Pages sütunu neden boş kalıyor?

**1. Satır anında eklenir, sayfa sayısı henüz yok.** Dosyayı eklediğinizde tabloya satır düşer ve `PdfLoadRequest` yayınlanır. `Pages` sütunu (`IntColumn.PAGES`) doğrudan `descriptor.pages()` property'sine bağlıdır; bu property `0` ile başlar ve `IntColumn` değeri 0/null ise **boş string** gösterir (`pdfsam-ui-components/.../IntColumn.java` — `getTextValue` içinde `item > 0` kontrolü).

**2. Yükleme arka planda, tek thread'li bir kuyruktan geçer.** `PdfLoadController` isteği alır, durumu `REQUESTED` yapar ve işi `Executors.newSingleThreadExecutor()` ile tek iş parçacıklı bir kuyruğa atar (`pdfsam-service/.../PdfLoadController.java`). Yani aynı anda eklenen tüm dosyalar **sırayla** yüklenir; başka bir araçta başlatılmış yüklemeler de aynı kuyruğu bloke edebilir.

**3. Sayfa sayısı ancak dosyanın tamamı parse edilince bilinir.** PDF'te sayfa sayısı başlıkta düz bir alan değildir; sayfa ağacının (page tree) ayrıştırılması gerekir. `DefaultPdfLoadService.load` dosyayı SAMBox ile açar (`PDFParser.parse(...)`), ardından `DefaultSAMBoxLoader` içinde:

```java
descriptor.pages(document.getNumberOfPages());
```

satırı işletildiğinde property güncellenir, JavaFX observer'ı tetiklenir ve sütun anında dolar. Durum güncellemeleri `Platform.runLater` ile FX thread'ine döner (`DefaultPdfLoadService.java`). Bu sırada ilk sütundaki yükleme göstergesi (spinner) döner.

## Süreyi uzatan etkenler

- **Tek iş parçacıklı kuyruk**: çok dosya eklerseniz (veya hemen önce başka yükleme varsa) her dosya sıradaki işi bekler.
- **Büyük, şifreli veya hasarlı PDF'ler**: parse uzar; şifrelilerde parola denemesi, bozuklarda toparlama süresi eklenir.
- **Yavaş disk / ağ sürücüsü**: dosyanın tamamı okunup ayrıştırılır.

Yani davranış bir hata değil, "UI'ı kilitlememek için" yapılmış asenkron yükleme tasarımının doğal sonucu — sütun, dosya arka planda tamamen ayrıştırılana kadar boş görünür. Ekranı kapatmayan kısa bir ipucu (örn. yükleme sırasında "…" göstermesi) isterseniz `IntColumn.PAGES` hücre fabrikası üzerinden eklenebilir.

Not: Çalışma dizinizde `MergeSelectionPane.java`'da Size/Last Modified sütunlarını kaldıran bekleyen bir değişiklik var; sorunuzla ilgisi yok, dokunmadım.