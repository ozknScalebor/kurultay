İyi bir soru — bunun cevabı büyük ihtimalle kodda: sayfa sayısının nasıl ve ne zaman hesaplandığına bakmam gerekiyor. İlgili kodu inceleyeyim.

Kilit noktayı buldum: sayfa sayısı `DefaultSAMBoxLoader` içinde, PDF belgesi açıldığında hesaplanıyor. Şimdi bu yükleme akışının tamamını (descriptor, loader, event kuyruğu) inceleyeyim.

`DefaultSAMBoxLoader` sayfa sayısını descriptor'a yazıyor. Şimdi descriptor'ın kendisini ve bu yüklemeyi tetikleyen servisi (asenkron mekanizma) okuyayım.

Akış netleşiyor: `PdfLoadController` tek thread'li bir executor kullanıyor. Bu controller'ı ve Pages sütununun (`IntColumn.PAGES`) descriptor'a nasıl bağlandığını okuyayım.

Ana parçalar el'de. Son olarak, merge aracında satır eklendiğinde `PdfLoadRequest`'in nerede yayınlandığını ve `ObservableAtomicReference`'ın davranışını doğrulayayım.

Son doğrulama: `MultipleSelectionPane`'de satır eklendiğinde yükleme isteğinin nasıl gönderildiğine bakayım.

Okuma boş döndü; dosya yolunu doğrulayıp ilgili bölümü tekrar okuyayım.

Sorunun cevabını kodda tam olarak tespit ettim. Bu bir hata değil, kasıtlı bir asenkron tasarım. İşte akış:

## Neden Pages sütunu gecikmeli doluyor?

**Kısa cevap:** Sayfa sayısı, dosya eklenirken bilinmiyor; PDF'in gerçekten parse edilmesiyle (arka planda, tek bir iş parçacığında) hesaplanıyor. Bu bitene kadar sütun kasıtlı olarak boş gösteriliyor.

### Akış (kod referanslarıyla)

1. **Dosya eklendiği anda satır hemen belirir ama sayfa bilgisi yoktur**
   - `PdfDocumentDescriptor` oluşturulduğunda sayfa sayısı sıfırla başlar:
     `pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java:54`
     ```java
     private final ObservableAtomicReference<Integer> pages = new ObservableAtomicReference<>(0);
     ```
   - Pages sütunu (`IntColumn.PAGES`), 0 ve negatif değerleri **boş string** olarak çizer:
     `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/IntColumn.java:49-54` → `item > 0` değilse `StringUtils.EMPTY` döner. Yani "0" değil, boş görünür.
   - Dosya adı ve boyutu ise hemen dolar, çünkü bunlar için PDF'i açmaya gerek yoktur — sadece dosya sistemi bilgisidir (`FileColumn`, `LongColumn`).

2. **Yükleme arka planda, tek thread'li bir kuyrukta yapılır**
   - Ekleme/drag-drop işlemi bir `PdfLoadRequest` yayınlıyor (`SelectionTableToolbar`, `FilesDropController`).
   - `PdfLoadController` bunu alıp **`Executors.newSingleThreadExecutor()`** ile sıraya koyuyor:
     `pdfsam-service/src/main/java/org/pdfsam/service/pdf/PdfLoadController.java:56,76-80`. Tüm PDF'ler **tek bir arka plan thread'inde sırayla** yüklenir — UI thread'i kilitlenmesin diye.

3. **Sayfa sayısı asıl burada hesaplanır**
   - `DefaultPdfLoadService.load()` dosyayı SAMBox ile tamamen açar (`PDFParser.parse(...)`): `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultPdfLoadService.java:80-83`
   - Sonra `DefaultSAMBoxLoader` sayfa sayısını descriptor'a yazar:
     `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java:43`
     ```java
     descriptor.pages(document.getNumberOfPages());
     ```

4. **Sütun otomatik güncellenir**
   - `pages` bir `ObservableAtomicReference` (JavaFX `ObservableValueBase`) olduğu için, Pages sütunu buna bağlıdır (`IntColumn.PAGES.getObservableValue` → `data.descriptor().pages()`). Değer değişince hücre kendiliğinden yenilenir — bu "bir süre sonra dolma" anıdır.

### Gecmeyi uzatan etkenler

- **Tek thread'li kuyruk:** Aynı anda çok dosya eklediyseniz, her PDF sırayla parse edilir. Sıranın başındaki büyük bir PDF, sonraki satırların sayfa sayısını geciktirir.
- **PDF'in kendisi:** Sayfa sayısı, documer'ın yapısının (xref, page tree) okunmasını gerektirir; büyük/karmaşık/bozuk xref'li dosyalar yavaş açılır (bozuk xref'te kütüphane dosyayı baştan onarmaya çalışabilir).
- **Disk hızı:** Ağ sürücüsü/USB'den gelen dosyalar çok daha yavaş yüklenir.
- **Windows Defender / antivirüs:** Her açılan dosyayı taradığı için ilk açılışı belirgin şekilde uzatabilir.
- **JVM ısınması:** Uygulama yeni açıldıysa ilk yükleme daha yavaş olur.

### Dikkat edilmesi gereken uç durumlar

- **Şifreli PDF** → `ENCRYPTED` durumuna geçer, şifre girilmeden sayfa sayısı hiç dolmaz (`DefaultPdfLoadService.java:84-86`).
- **Bozuk/okunamayan PDF** → `WITH_ERRORS` durumuna geçer, yine dolmaz. Bu durumları Loading sütunundaki durum ikonlarından (saat/ok/anahtar/uyarı) görebilirsiniz.

**Özet:** Tasarım gereği UI donmasın diye dosya eklenirken sadece adı/boyutu gösterilir; sayfa sayısı, PDF'in arka planda tek sıralı kuyrukta parse edilmesi bittikten sonra observable üzerinden tabloya dolar. Gecikme; dosya boyutu, kuyruktaki dosya sayısı, disk hızı ve antivirüs taramasına göre uzayıp kısalır.