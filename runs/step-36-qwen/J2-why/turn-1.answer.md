Merge aracında sayfa sayısının nasıl ve nereden geldiğine bakıp nedenini açıklayacağım. Önce ilgili sınıfları bulayım.

Sütunun kendisi descriptor'daki bir `pages` değerini bağlıyor. Şimdi bu değerin nerede, ne zaman hesaplandığına bakayım.

Değerin `DefaultSAMBoxLoader` içinde, belge açıldıktan sonra set edildiğini gördüm. Şimdi bu yüklemenin ne zaman ve hangi iş parçacığında (thread) tetiklendiğini bulayım.

Şimdi `DefaultPdfLoadService` ve `PdfLoadController`'a bakıp yükleme işinin asenkron olarak nasıl koştuğunu göreyim.

Mekanizmanın büyük kısmı netleşti: satır anında ekleniyor ama sayfa sayısı arka planda, tüm belge SAMBox ile parse edildikten sonra set ediliyor. Satır verisi ile ekleme akışını da doğrulayayım.

Bunu tasarım gereği asenkron bir yükleme açıklandı. Zincir şöyle işliyor:

**Neden boş kalıyor?**

1. **Satır, dosya eklenir eklenmez tabloya giriyor ama sayfa sayısı henüz yok.** Dosya eklendiğinde `SelectionTable.onLoadDocumentsRequest` satırı hemen ekleyip bir `PdfLoadRequest` yayınlıyor (`pdfsam-ui-components/.../selection/multiple/SelectionTable.java:539-553`). O anda `PdfDocumentDescriptor` içindeki `pages` alanı 0 ile başlıyor (`pdfsam-model/.../pdf/PdfDocumentDescriptor.java:54`), bu yüzden Pages hücresi boş/0 görünüyor.

2. **Sayfa sayısı arka planda, tüm PDF parse edildikten sonra hesaplanıyor.** `PdfLoadController` isteği alıp işi tek iş parçacıklı (single-thread) bir executor'a veriyor (`pdfsam-service/.../pdf/PdfLoadController.java` — `Executors.newSingleThreadExecutor()`). UI donmasın diye bu iş bilinçli olarak JavaFX thread'inin dışında koşuyor; bunun bedeli de sütunun "sonra" dolması.

3. **Zaman alan işlem, belgenin tamamının SAMBox ile açılması.** `DefaultPdfLoadService.load`, her dosya için `PDFParser.parse(new BufferedSeekableSource(new FileChannelSeekableSource(...)))` ile belgeyi baştan sona parse ediyor, ardından `DefaultSAMBoxLoader` sayfa sayısını set ediyor: `descriptor.pages(document.getNumberOfPages())` (`pdfsam-service/.../pdf/DefaultSAMBoxLoader.java:43`). Yani sayfa sayısı ucuz bir metadata okuması değil; aynı yükleme sürüm, başlık/yazar gibi bilgileri de dolduruyor.

4. **Sütun bu değere observable olarak bağlı.** `SelectionTableRowData` kurucuda `descriptor.pages()` değişimini dinliyor ve `selectedPages`'i yeniden hesaplıyor (`SelectionTableRowData.java:51`); `SelectedPagesColumn` da hücreyi `selectedPages`'e bağlıyor. Yani tablo, parse bitip property set edilene kadar boş kalıyor, sonra kendiliğinden doluyor.

**Süreyi uzatan etkenler:**

- Büyük/karmaşık PDF'ler (çok sayfa, çok gömülü nesne/font) parse'te uzun sürüyor.
- Tüm yükleme istekleri uygulamada **tek bir sıralı executor** üzerinden gidiyor: bir seferde çok dosya eklerseniz (veya workspace geri yüklemesi/başka bir araçtan bekleyen yükleme varsa) dosyalar sıraya girer, sonraki dosyalar bekler.
- Dosya ağ sürücüsü/yavaş diskteysede okuma yavaşlar.
- Şifreli dosyalarda parola yoksa yükleme `ENCRYPTED` durumunda kalır; parola girilene kadar Pages hiç dolmaz.

Kısacası bu bir hata değil, kasıtlı bir tasarım: tablo anında çiziliyor, PDF arka planda tam olarak parse ediliyor ve sayfa sayısı observable property üzerinden hücreye ulaşıyor. Eğer bu gecikmeyi kısaltmak isterseniz sayfa sayısını yalnızca xref/sayfa ağacından hızlıca okuyan bir ayrı (lightweight) sayaç eklemek mümkün olurdu — isterseniz bunun nasıl yapılabileceğine de bakabilirim.