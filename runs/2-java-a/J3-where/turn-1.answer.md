## Kısa Cevap

Sayfa sayısı, **`SAMBoxPdfLoadService`** sınıfı tarafından okunuyor (modül: `pdfsam-service`). Bu sınıf PDF'i SAMBox/PDFBox ile yükler ve sonucu `PdfDocumentDescriptor` üzerindeki `pages()` gözlemlenebilir (observable) property'sine yazar; seçim tablosu da bu property'yi dinler.

## Detaylar ve Kanıtlar

**1. Yükleme mantığı — `pdfsam-service` modülü:**
- Ana kaynak: `pdfsam-service/src/main/java/org/pdfsam/service/pdf/SAMBoxPdfLoadService.java` (`DefaultPdfLoadService` aracılığıyla koordine edilir). Mimari özetinde belirtildiği gibi `pdfsam-service`, "PDF document loading/parsing" (PDF yükleme/ayrıştırma) işlevini üstlenir.

**2. Test kanıtı — `pdfsam-service/src/test/java/org/pdfsam/service/pdf/SAMBoxPdfLoadServiceTest.java`:**

```java
var descriptor = PdfDocumentDescriptor.newDescriptorNoPassword(testFile.toFile());
descriptor.moveStatusTo(PdfDescriptorLoadingStatus.REQUESTED);
victim.load(toLoad, RequiredPdfData.DEFAULT);
...
await().atMost(ofSeconds(2))
        .until(() -> PdfDescriptorLoadingStatus.LOADED == descriptor.loadingStatus().getValue());
assertEquals(2, item.pages().getValue().intValue());
```

Burada akış şu şekildedir:
- Dosya seçim tablosuna eklenince bir `PdfDocumentDescriptor` oluşturulur ve durumu `REQUESTED` olur.
- `SAMBoxPdfLoadService.load(...)` çağrılır; belge SAMBox ile açılır.
- Yükleme `LOADED` durumuna geçince **`pages()`** property'si doldurulur (testte 2 sayfa bekleniyor: `assertEquals(2, item.pages().getValue().intValue())`).

**3. Sayfa sayısının taşındığı yer — `pdfsam-model`:**
- `PdfDocumentDescriptor` (`pdfsam-model` modülünde, `org.pdfsam.model.pdf` paketi) `pages()` adlı bir gözlemlenebilir değer sunar. Seçim tablosu (JavaFX bileşeni, `pdfsam-ui-components`) bu değere bağlanır; yani tablo sayıyı kendisi okumaz, servisin doldurduğu descriptor property'sini dinler.

**Özet akış:** Seçim tablosuna dosya eklenir → `PdfDocumentDescriptor` oluşur → `SAMBoxPdfLoadService` (`pdfsam-service`) belgeyi yükler → `PdfDescriptorLoadingStatus.LOADED` → descriptor'ın `pages()` property'si güncellenir → tablo bu değişikliği EventStudio/observer mekanizması üzerinden görüntüler.