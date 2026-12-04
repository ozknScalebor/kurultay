## Finding
Bu bir hata değil, tasarım gereği asenkron bir davranış: satır anında eklenir ama "Pages" değeri ancak PDF'in arka planda parse edilmesi bitince hesaplanabilir.

Tam zincir:

1. **Satır anında, boş eklenir.** Merge tablosuna dosya eklendiğinde (Add butonu veya drag&drop) `SelectionTable.onLoadDocumentsRequest` (`pdfsam-ui-components/.../selection/multiple/SelectionTable.java:538-554`) `PdfDocumentDescriptor` için hemen satır ekler. Descriptor'ın pages değeri **0 ile başlar** (`pdfsam-model/.../pdf/PdfDocumentDescriptor.java:54`), `IntColumn.PAGES.getTextValue` ise 0/null için **boş string** döner (`IntColumn.java:49-54`) → hücre boş görünür.
2. **Yükleme arka planda kuyruğa girer.** Aynı `PdfLoadRequest` `PdfLoadController.request`'e düşer (`pdfsam-service/.../pdf/PdfLoadController.java:75-80`); yükleme, **uygulama genelinde tek bir thread'li** `Executors.newSingleThreadExecutor()` üzerinde çalışır (`PdfLoadController.java:56`).
3. **Pages ancak parse sonrası set edilir.** `DefaultPdfLoadService.load` durumu LOADING yapıp dosyayı SAMBox ile tamamen parse eder (`PDFParser.parse`, `DefaultPdfLoadService.java:76-83`); bu bittikten sonra `DefaultSAMBoxLoader.accept` çalışır ve `descriptor.pages(document.getNumberOfPages())` çağrılır (`DefaultSAMBoxLoader.java:43`). Hücre değeri fabrikası doğrudan `descriptor.pages()` observable'ını dinlediğinden (`SelectionTableColumn.cellValueFactory`, `SelectionTableColumn.java:84-91`), değer set set edilmez hücre dolar.

Yani "boş kalma süresi" = **SAMBox parse süresi** (+ kuyrukta bekleyen iş). Beklemeyi uzatan etkenler:

- **Tek thread'li sıra**: tüm araçlardaki tüm yüklemeler aynı executor'ı paylaşır; büyük bir PDF, bir workspace restore'u ya da PDF listesi yüklemesi (`PdfLoadController.java:88-107`) parse ediliyorsa yeni dosyanın Pages değeri sırayı bekler.
- **Dosya boyutu/şifreleme**: büyük veya şifreli PDF'lerde parse belirgin biçimde uzar. Merge aracı yalnız `RequiredPdfData.DEFAULT` istediğinden (`Tool.requires`, `Tool.java:55-57`) bookmark okuma gibi ek maliyet yok; beklenen süre esas olarak parse'ın kendisidir.
- Bu sırada Loading sütunu LOADING göstergesiyle ilerlemeyi zaten bildirir; UI thread'i bloklanmadığı için bu gecikme bilinçli bir tercih (arayüz donmasın diye yükleme arka planda).

Küçük bir kusur da fark ettim: status değişimleri `Platform.runLater` ile FX thread'ine taşınırken (`DefaultPdfLoadService.fxMoveStatusTo`, `DefaultPdfLoadService.java:99-101`), pages/metadata/version **loader thread'inden** set ediliyor (`DefaultSAMBoxLoader.java:43-53`, aynı şekilde `BookmarksLevelSAMBoxLoader`). Bu bir FX-thread tutarsızlığı; gecikmenin nedeni değil (değişim yine tetikleniyor) ama teorik olarak hücre yeniden çiziminde yarış koşulu yaratabilir.

## Goal
Kullanıcının gördüğü gecikmenin açıklaması (yapıldı); isteğe bağlı olarak loader thread'inden descriptor observable'larına yapılan yazışların FX thread'ine taşınması.

## Steps
Davranış olduğu gibi doğru çalıştığı için **kod değişikliği gerekmiyor**. İstenirse yapılabilecek tek küçük iyileştirme:

1. `DefaultSAMBoxLoader.accept` ve `BookmarksLevelSAMBoxLoader.accept` içindeki descriptor mutasyonlarını (`pages`, `setVersion`, metadata) `Platform.runLater` ile sarmalamak — `DefaultPdfLoadService.fxMoveStatusTo`'daki mevcut örüntüyle aynı hale getirir ve FX-thread kuralını tutarlı kılar. Etkisi görsel tutarlılık; Pages sütununun dolma zamanını değiştirmez.

## Checks
- `mvn --batch-mode --update-snapshots -DskipTests verify` derleme kontrolü.
- İlgili mevcut testler: `pdfsam-service/src/test/.../PdfLoadControllerTest.java`, `SAMBoxPdfLoadServiceTest.java`, `pdfsam-ui-components/.../IntColumnTest`/`SelectionTableWithoutDuplicateTest` (Pages sütunu davranışı).

## Risks and open questions
- Yok. Gecikmenin kendisi bir kusur değil; parse'ı "daha erken" yapmanın pratik bir yolu yok (sayfa sayısı ancak trailer/katalog okununca bilinir). Executor'u paralel hale getirmek kaynak kullanımını değiştireceğinden küçük değişiklik kapsamına almadım.