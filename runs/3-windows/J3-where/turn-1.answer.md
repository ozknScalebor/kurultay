## Kurul Karşılaştırması

**Uyuşan ve proje bağlamıyla doğrulanan iddialar (her iki cevapta da mevcut):**
- Sayfa sayısı **seçim tablosunun kendisinde okunmaz**; tablo yalnızca descriptor'daki değeri gösterir. Bu, mimari özetle tutarlıdır: seçim tabloları `pdfsam-ui-components`'ta bir UI bileşenidir, asenkron PDF yükleme ise `pdfsam-service`'in görevidir.
- Asıl okuma **servis katmanında** yapılır. Kanıt `SAMBoxPdfLoadServiceTest.load`: `victim.load(toLoad, RequiredPdfData.DEFAULT)` sonrası `assertEquals(2, item.pages().getValue().intValue())` — servis, sayfa sayısını descriptor'a yazıyor.
- Değer `PdfDocumentDescriptor.pages()` üzerinde tutulur (model katmanı); durum geçişleri `INITIAL → REQUESTED → LOADED / WITH_ERRORS / ENCRYPTED` testte açıkça görülüyor.
- Yükleme bir `PdfLoader` strateji zinciriyle koordine edilir (depo haritası tanımı).

**Önemli uyuşmazlık — sınıf adı:**
- A: `SAMBoxPdfLoadService`; B: `DefaultPdfLoadService`. Test sınıfının adı `SAMBoxPdfLoadServiceTest` ve depo haritası "SAMBoxPdfLoadService (DefaultPdfLoadService)" diyerek parantez içinde ikinci adı veriyor. Bu kod tabanındaki **geçerli sınıf adı `SAMBoxPdfLoadService`**'dir; B'nin verdiği ad aynı bileşenin eski/alternatif adıdır. Bu noktada A haklı, ancak B'nin uçtan uca akışı (model → servis → tablo bağlamı, asenkronluk, şifreli dosya davranışı) daha eksiksizdir.

**Ayıklanan / yumuşatılan iddialar:**
- İki cevap tablo için farklı paketler veriyor (`...selection` ile `...selection.table`) ve B `getNumberOfPages()` metodunu iddia ediyor — bunlar sağlanan bağlamda doğrulanamadığından nihai cevaba genel ifadelerle alındı.
- B'nin `pdfsam-fonts`/`Type0FontsProvider` notu soruyla ilgisiz; çıkarıldı.

---

## Nihai Cevap

**Seçim tablosuna eklenen bir PDF dosyasının sayfa sayısı, `pdfsam-service` modülündeki `SAMBoxPdfLoadService` sınıfında okunur** (`org.pdfsam.service.pdf`; eski/ad alternatifi `DefaultPdfLoadService`). Seçim tablosu sınıfının kendisi PDF'i açıp okumaz.

**Akış:**

1. **Tetikleme:** Dosya tabloya eklendiğinde bir `PdfDocumentDescriptor` oluşturulur ve servis çağrılır: `load(toLoad, RequiredPdfData.DEFAULT)`.
2. **Okuma:** `SAMBoxPdfLoadService`, belgeyi **arka planda / asenkron** olarak açar; `PdfLoader` strateji zinciri (SAMBox motoru üzerinden) sayfa sayısını, meta veriyi, PDF sürümünü ve yer imi seviyesini çıkarır.
3. **Sonucun yazılması:** Sayfa sayısı `PdfDocumentDescriptor.pages()` observable property'sine yazılır; yükleme durumu `INITIAL → REQUESTED → LOADED` şeklinde ilerler. Bozuk dosyada `WITH_ERRORS`, şifreli dosyada `ENCRYPTED` durumuna geçilir; şifreli belgede sayfa bilgisi ancak parola verilerek (`PdfDocumentDescriptor.newDescriptor(file, password)`) yeniden yüklendiğinde dolar.
4. **Görüntüleme:** `pdfsam-ui-components`'taki seçim tablosu, descriptor'ın `pages()` değerini bağlayıp gösterir; değer asenkron geldiğinde tablo kendiliğinden güncellenir.

**Kanıt:** `SAMBoxPdfLoadServiceTest.load` testi — `victim.load(toLoad, RequiredPdfData.DEFAULT)` çağrısından sonra `assertEquals(2, item.pages().getValue().intValue())` ile sayfa sayısının bu servis tarafından doldurulduğu doğrulanıyor; `WITH_ERRORS` ve `ENCRYPTED` durumlarının da aynı yükleme zincirinde tespit edildiği aynı test sınıfında assert ediliyor.