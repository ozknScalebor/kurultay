## Bulgu

Merge'de Pages sütununun geç dolması bir hata değil, asenkron yüklemenin doğal sonucu. İncelenen zincir:

1. **Satır anında eklenir, Pages 0 ile başlar** — `SelectionTable.onLoadDocumentsRequest` satırı hemen ekler ve `PdfLoadRequest` yayınlar (SelectionTable.java:539-554). `PdfDocumentDescriptor.pages` başlangıç değeri 0 (PdfDocumentDescriptor.java:54), `IntColumn.PAGES.getTextValue` değer `<= 0` iken boş string basar (IntColumn.java:49-54) → sütun boş görünür.
2. **Yükleme tek thread'de sıraya girer** — `PdfLoadController` tüm yükleme isteklerini `Executors.newSingleThreadExecutor()` üzerinden sırayla işler (PdfLoadController.java:56, 76-80); çok dosya ya da başka araçtaki yükleme, Merge'in işini bekletir.
3. **Sayfa sayısı tam parse sonunda set edilir** — `DefaultPdfLoadService.load` belgeyi `PDFParser.parse(...)` ile baştan sona SAMBox'ta açar (DefaultPdfLoadService.java:80-83), maliyet dosya boyutuyla orantılı; ardından `DefaultSAMBoxLoader.accept` içinde `descriptor.pages(document.getNumberOfPages())` çalışır (DefaultSAMBoxLoader.java:43) ve observable hücreyi günceller (ObservableAtomicReference.java:44-47). Gecikme = tek thread kuyruğu + tam parse süresi.
4. Hiç dolmama durumları: şifreli (`ENCRYPTED`) veya bozuk (`WITH_ERRORS`) dosyalarda parse tamamlanmaz, `pages` 0 kalır (DefaultPdfLoadService.java:84-90). Merge yalnız `RequiredPdfData.DEFAULT` istediği için (Tool.java:55-57) bookmark yüklemesi gecikmeye katkı yapmaz.

Yan bulgu: durum geçişleri `Platform.runLater` ile FX thread'ine taşınırken (DefaultPdfLoadService.java:99-101) `pages`/versiyon/meta veri güncellemeleri arka plan thread'inden doğrudan yapılıyor; `ObservableAtomicReference` dinleyicileri çağıran thread'de ateşlediği için Pages hücresinin `updateItem`'ı FX Application Thread dışında çalışıyor.

## Plan (onaya sunulan değişiklik — kod henüz değişmedi)

1. `DefaultSAMBoxLoader.accept` (satır 43-53): `pages`/`setVersion`/meta veri yazımlarını `Platform.runLater` içine al (fxMoveStatusTo kalıbıyla aynı); `DefaultSAMBoxLoaderTest.java:64`'teki senkron assertion uyarlanmalı.
2. (İsteğe bağlı UX) `IntColumn.PAGES` cellFactory: `LOADING` ve `pages == 0` iken "..."/`ProgressIndicator` göster; `ENCRYPTED`/`WITH_ERRORS`'ta boş kalmalı.
3. (İsteğe bağlı performans) `PdfLoadController`'da tek thread yerine sınırlı havuz + `DefaultPdfLoadService.load`'un belge başına iş dağıtımı; `onShutdown`'daki `shutdownNow` korunmalı.

Hiçbir kalıcı ayar anahtarı, event sözleşmesi veya çalışma alanı davranışı değişmez. Doğrulama: `mvn --batch-mode --update-snapshots -DskipTests verify` + xvfb-run headless verify; referans testler `SAMBoxPdfLoadServiceTest`, `DefaultSAMBoxLoaderTest`, `IntegerColumnTest`, `MultipleSelectionPaneTest`.

## Durum

`no_change`: Görev bir "neden" sorusuydu; kod inceledi, neden belgelendi (yukarıda), kod değişikliği gerekmedi/ben planlayıcı olarak değişiklik yapmam.