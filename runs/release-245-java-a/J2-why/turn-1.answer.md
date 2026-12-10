## Bulgu

Merge aracında Pages sütununun bir süre boş kalıp sonra dolmasının nedeni: **tablo satırı anında ekleniyor, ama sayfa sayısı PDF arka planda tamamen ayrıştırıldıktan sonra ancak elde ediliyor.** Bu tasarım gereği asenkron bir davranıştır, hata değildir (eminlik: yüksek, tüm zincir kodda izlendi).

Akış:
1. Dosya eklendiğinde `SelectionTableToolbar.AddButton` aracın istasyonuna `PdfLoadRequest` yayınlar (SelectionTableToolbar.java:101-104); `SelectionTable.onLoadDocumentsRequest` satırı hemen tabloya ekler (SelectionTable.java:538-548).
2. Satırdaki Pages hücresi `descriptor.pages()` observable'ına bağlıdır (IntColumn.java:44-46; hücre fabrikası SelectionTableColumn.java:84-87,103). Descriptor'ın `pages` değeri **0 ile başlar** (PdfDocumentDescriptor.java:54) ve `IntColumn.PAGES.getTextValue` 0/null'u boş string olarak gösterir (IntColumn.java:49-54) → hücre boş görünür.
3. `PdfLoadController.request` işi **tek iş parçacıklı** bir executor'a kuyruklar (PdfLoadController.java:56, 75-80). `DefaultPdfLoadService.load` belgeyi SAMBox `PDFParser.parse(...)` ile **tam olarak** ayrıştırır (DefaultPdfLoadService.java:80-83); `DefaultSAMBoxLoader.accept` sonra `descriptor.pages(document.getNumberOfPages())` yazar (DefaultSAMBoxLoader.java:43). Observable tetiklenir (ObservableAtomicReference.java:44-47) ve hücre dolar.

Boşluk süresini uzatan etkenler: SAMBox'ın yalnızca sayfa sayısını değil tüm belge yapısını parse etmesi (süre dosya boyutuyla artar) ve executor'ın tek thread'li olması (belgeler sırayla yüklenir; kuyrukta önceki dosyalar varsa bekletilir).

Ayrıca not: yükleme durum güncellemeleri `Platform.runLater` ile FX thread'ine aktarılırken (DefaultPdfLoadService.java:99-101), `pages` güncellemesi arka plan thread'inden doğrudan `fireValueChangedEvent()` tetikler (ObservableAtomicReference.java:44-47) — gecikmenin nedeni değil, aynı zincirdeki bir thread disiplini tutarsızlığı.

## Durum

Kod değişikliği yapılmadı (soru niteliğinde teşhis). İstenirse olası iyileştirmeler: Pages hücresi `LOADED` durumuna kadar "…" yer tutucusu göstermek (IntColumn.PAGES) veya executor'ı sınırlı havuza çevirip `pages` güncellemesini `Platform.runLater` ile sarmak — ikincisi `DefaultPdfLoadService`'in sıralı çalışma varsayımını da değiştirmeyi gerektirir.