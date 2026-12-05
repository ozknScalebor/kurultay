## Nihai Cevap

Sayfa sayısı **`SAMBoxPdfLoadService`** sınıfında okunuyor — `pdfsam-service` modülü, `org.pdfsam.service.pdf` paketi (`pdfsam-service/src/main/java/org/pdfsam/service/pdf/SAMBoxPdfLoadService.java`).

### Akış

1. Kullanıcı PDF'i seçim tablosuna eklediğinde bir `PdfLoadRequest` olay olarak yayınlanır.
2. **`PdfLoadController`** (yükleme executor'una sahip servis denetleyicisi) isteği alır ve `SAMBoxPdfLoadService.load(...)` çağrısını yapar.
3. `SAMBoxPdfLoadService`, **`PdfLoader` strateji zincirini** koordine eder (varsayılan `DefaultSAMBoxLoader`; şifreli PDF'ler için diğer loader'lar) ve SAMBox ile belgeyi açarak **sayfa sayısı, metadata, sürüm ve bookmark seviyelerini** çıkarır. Sayfa sayısı bu sınıfın yürütmesinde okunur.
4. Sonuç, **`PdfDocumentDescriptor.pages()`** gözlemlenebilir (observable) JavaFX property'sine yazılır; yükleme durumu `INITIAL → REQUESTED → LOADED` olarak ilerler (hata durumunda `WITH_ERRORS`, şifreli durumda `ENCRYPTED`).
5. `pdfsam-ui-components` içindeki seçim tablosu bu değeri yalnızca bu property'den bind ederek **gösterir**; PDF dosyasını kendisi okumaz.

### Kanıt (projedeki test)

`SAMBoxPdfLoadServiceTest.load()`:

```java
victim.load(toLoad, RequiredPdfData.DEFAULT);
await().atMost(ofSeconds(2))
        .until(() -> PdfDescriptorLoadingStatus.LOADED == descriptor.loadingStatus().getValue());
assertEquals(2, item.pages().getValue().intValue());
```

### Konsey değerlendirmesi

İki uzman da temelde aynı sınıfta hemfikir; gerçek bir çelişki yoktur. **B**'nin eklediği `PdfLoadController` aracısı, mimari dokümandaki "document loading ... executors owned by the service controllers (`PdfLoadController` ...)" ifadesiyle tutarlı olduğundan cevaba dahil edildi. Buna karşılık **B**'nin seçim tablosunu doğrudan `org.pdfsam.ui.components.io` paketine yerleştiren iddiası proje bağlamıyla doğrulanamadı (o paket `PdfVersionCombo`/`PdfVersionFilter` gibi bileşenler içeriyor); bu detay çıkarıldı. Seçim tablolarının `pdfsam-ui-components` modülünde olduğu bilgisi ise mimari özetle desteklenmektedir.

**Özet:** Okuma `SAMBoxPdfLoadService`'te yapılır; değer `PdfDocumentDescriptor.pages()` ile taşınır, seçim tablosu yalnızca görüntüler.