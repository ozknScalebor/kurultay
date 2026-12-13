Bu, PDFSam projesidir (PDF Split and Merge). Sayfa sayısının nasıl ayarlandığını görmek için seçim tablosunun ("Pages" sütunu) nasıl çalıştığına bakayım.

`Pages` sütunu buradaki seçim tablosundadır. `IntColumn` (Pages sütunu) ve bu değeri dolduran yükleme servislerine bir bakayım.

`Pages` sütunu `descriptor.pages()`'e bağlanıyor. Şimdi bu değeri asenkron olarak dolduran yükleyiciye bir bakayım:

Resmin tümü oluştu — bunu teyit etmek için bir yüklemenin tabloya nasıl eklendiğini kontrol edeyim:

Sorunun cevabını kodda buldum — bu bir hata değil, **bilinçli bir asenkron yükleme tasarımı**. İşte akış:

## Neden gecikme oluyor?

**1. Sayfa sayısı dosya eklenirken bilinmiyor**
`PdfDocumentDescriptor` oluşturulurken `pages` özelliği `0` ile başlıyor:

```java
// PdfDocumentDescriptor.java
private final ObservableAtomicReference<Integer> pages = new ObservableAtomicReference<>(0);
```

`IntColumn.PAGES` ise 0 veya null değerini **boş string** olarak gösteriyor (`getTextValue` içinde `item > 0` kontrolü var). Yani satır eklenir eklenmez tabloda görünür ama Pages henüz "0" → boş.

**2. Sayfa sayısını öğrenmek için PDF'in tamamen parse edilmesi gerekiyor**
`DefaultPdfLoadService.load()` içinde dosya SAMBox ile açılıyor:

```java
try (PDDocument document = PDFParser.parse(
        new BufferedSeekableSource(new FileChannelSeekableSource(current.getFile())),
        current.getPassword())) {
```

Bu işlem pahalı olduğundan (dosyanın xref yapısı okunur), UI thread'ini dondurmamak için `PdfLoadController` bunu **arka planda tek thread'li bir executor'da** çalıştırıyor:

```java
// PdfLoadController.java
private final ExecutorService executor = Executors.newSingleThreadExecutor();
...
executor.execute(() -> loadService.load(event.getDocuments(), ...));
```

**3. Yüklemeler tek thread'de sırayla yapılıyor**
`newSingleThreadExecutor()` nedeniyle aynı anda birden fazla dosya eklediyseniz (veya Merge'e sırayla dosya atıyorsanız) kuyruk oluşur; her satırın Pages'i kendi yüklemesi bitince dolar. Bu tek başına bile "bir süre boş kalma" süresini uzatabilir.

**4. Dolması anı**
Yükleme bitince `DefaultSAMBoxLoader` sayfa sayısını yazar:

```java
descriptor.pages(document.getNumberOfPages());
```

Bu bir JavaFX observable property olduğundan, `IntColumn` buna bağlı (`data.descriptor().pages()`) olduğu için hücre otomatik güncellenir. Status de `REQUESTED → LOADING → LOADED` şeklinde ilerler; `LOADING` sırasında Load sütununda gösterge görünür, `LOADED` olunca Pages dolar.

## Gecikmeyi uzatan pratik etkenler

- **Büyük PDF dosyaları** — parse süresi dosya boyutu ve karmaşıklığıyla artar
- **Yavaş disk** (ağ sürücüsü, USB, senkronize cloud klasörü) — `FileChannelSeekableSource` dosyadan okur
- **Aynı anda çok dosya** — tek yükleme thread'inde sıra beklenir
- **Şifreli PDF** — `ENCRYPTED` durumuna geçer, şifre girilip yeniden yüklenene kadar Pages boş kalır
- **Bozuk/hatalı PDF** — `WITH_ERRORS` durumunda kalır ve Pages hiç dolmaz (0'da kalır)

Kısacası: UI'nin bloklanmaması için sayfa sayımı arka planda, sırayla yapılıyor; tablo observable bir property'ye bağlı olduğu için işlem tamamlandığında sütun kendiliğinden doluyor. Kısa bir gecikme normaldir; sürekli ve uzun boş kalıyorsa yukarıdaki etkenlere (özellikle dosya konumu ve boyutu) bakmak gerekir.