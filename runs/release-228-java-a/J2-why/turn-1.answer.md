## Finding

Boşluk bir hata değil, tasarım gereği asenkron yükleme; Pages hücresi, PDF arka planda tam olarak ayrıştırılana kadar bilinçli olarak boş bırakılıyor. Zincir şöyle işliyor:

1. **Satır anında eklenir, veri sonra gelir.** Add butonu ya da sürükle-bırak, merge istasyonuna bir `PdfLoadRequest` yayınlar; `SelectionTable.onLoadDocumentsRequest` (öncelik `MIN_VALUE`, yani ilk dinleyici) satırı hemen tabloya ekler ve isteği yeniden yayınlar — `pdfsam-ui-components/.../SelectionTable.java:538-554`. Add butonu tarafı: `SelectionTableToolbar.AddButton.loadDocuments` (`SelectionTableToolbar.java:97-106`), D&D tarafı: `FilesDropController` (`FilesDropController.java:84`).

2. **Yükleme arka planda, tek iş parçacıklı bir executor'da yapılır.** `PdfLoadController.request` descriptor'ı `REQUESTED` yapar ve yükleme işini `Executors.newSingleThreadExecutor()` üzerine kuyruğuna alır (`pdfsam-service/.../PdfLoadController.java:56,76-80`). Yani aynı anda birden fazla dosya eklediyseniz ya da hâlâ yüklenmekte olan bir belge varsa, yeni dosyanın yüklemesi **kuyrukta sıraya girer** — boşluk süresi bu yüzden uzayabilir.

3. **Gerçek zaman harcaması SAMBox ayrıştırmasıdır.** `DefaultPdfLoadService.load`, belgeyi arka planda tam olarak çözer: `PDFParser.parse(new BufferedSeekableSource(new FileChannelSeekableSource(file)), password)` (`DefaultPdfLoadService.java:80-82`). Süre dosyanın boyutu/karmaşıklığıyla (ve şifreliyse şifre çözümüyle) orantılı.

4. **Pages değeri ancak o zaman set edilir.** `DefaultSAMBoxLoader.accept` → `descriptor.pages(document.getNumberOfPages())` (`DefaultSAMBoxLoader.java:43`).

5. **Hücre 0'ı bilinçli olarak boş gösterir.** Descriptor `pages = 0` ile başlar (`PdfDocumentDescriptor.java:54`); `IntColumn.PAGES` hücresi `descriptor.pages()` observable'ına bağlıdır ve değer ≤ 0 iken `StringUtils.EMPTY` yazar (`IntColumn.java:44-54`). `pages()` set edilince observable tetiklenir ve hücre dolar; aynı anda `SelectedPagesColumn` (`SelectionTableRowData.selectedPages`, `SelectionTableRowData.java:50-51`) ve alttaki "Total pages" etiketi de yeniden hesaplanır (`MultipleSelectionPane.onTableItemsChange`).

Bu sırada **Loading sütunu** durumu gösterir (`LOADING` göstergesi; `LoadingColumn.java:60-72`) — yani boş Pages hücresinin yanında bir geri bildirim vardır. Durum geçişleri `Platform.runLater` ile FX thread'ine alınır (`DefaultPdfLoadService.java:99-101`), bu da mimarinin "FX thread'inde IO yok" değişmezine uygundur. Şifreli dosyalarda parola girilmeden `pages` hiç set edilmez (`ENCRYPTED` durumu), hatalı dosyalarda `WITH_ERRORS` olur.

## Goal

Davranış zaten doğru çalışıyor; kod değişikliği gerekmiyor. Soru bilgilendirme amaçlı olduğundan plan yalnızca isteğe bağlı iyileştirme alternatiflerini belgeliyor.

## Steps

1. Değişiklik yok. Boşluk süresi `DefaultPdfLoadService.load` içindeki SAMBox tam ayrıştırma süresi + `PdfLoadController`'daki tek iş parçacıklı kuyruk bekleme süresidir; "sonra dolması" beklenen davranıştır.
2. (İsteğe bağlı, şu an önerilmiyor) Boşluk algısı rahatsız ediciyse seçenekler: `LOADING` göstergesini Pages hücresinde de göstermek, ya da `PdfLoadController`'ın tek iş parçacıklı executor'unu paralelleştirmek — ikisi de mevcut tasarıma müdahale gerektirdiğinden bu görevin kapsamı dışında bırakıldı.

## Checks

- Okuma tabanlı doğrulama: yukarıdaki dosya ve satır referanslarıyla akış izlendi (`SelectionTableToolbar` → `PdfLoadRequest` → `SelectionTable.onLoadDocumentsRequest` → `PdfLoadController` → `DefaultPdfLoadService` → `DefaultSAMBoxLoader` → `descriptor.pages()` → `IntColumn` hücresi).
- Mevcut testler bu davranışı zaten kapsıyor: `IntegerColumnTest.pages`/`getNullTextValue` (0/null'da boş metin), `SAMBoxPdfLoadServiceTest` (yükleme sonrası metadata/pages dolması), `PdfLoadControllerTest`.

## Risks and open questions

Yok — kod değişikliği yapılmadı; davranış mimari değişmezle ("UI thread'inde dosya IO'su yok") uyumlu ve bilinçli bir tasarım.