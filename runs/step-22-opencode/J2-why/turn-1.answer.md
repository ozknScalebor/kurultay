Pages sütununun gecikmeli dolmasının nedeni, sayfa sayısının dosya eklenirken değil, arka planda PDF'in **tam olarak parse edilmesinden sonra** öğrenilmesi:

1. **Satır anında eklenir ama sayfa sayısı henüz yoktur:** `PdfDocumentDescriptor.pages` başlangıçta 0'dır (`pdfsam-model\...\PdfDocumentDescriptor.java:54`), `SelectionTableRowData.selectedPages` de 0 ile başlar (`SelectionTableRowData.java:46`).

2. **Yükleme arka planda, tek bir sırayla yapılır:** Dosya eklenince `PdfLoadRequest` yayınlanır ve `PdfLoadController` bunu **tek iş parçacıklı** bir executor ile sıraya alır (`pdfsam-service\...\PdfLoadController.java:56`). Yani dosyalar teker teker, sırayla yüklenir; önceki büyük bir dosya bitmeden sıradaki işlenmez.

3. **Sayfa sayısı ancak parse bitince set edilir:** `DefaultPdfLoadService` dosyayı SAMBox ile tamamen açar (`DefaultPdfLoadService.java:80`), sonra `DefaultSAMBoxLoader` sayfa sayısını yazar: `descriptor.pages(document.getNumberOfPages())` (`DefaultSAMBoxLoader.java:43`).

4. **Sütun bu değişikliği dinler:** `descriptor.pages()` değişince `selectedPages` yeniden hesaplanır (`SelectionTableRowData.java:51`) ve "Selected pages" sütunu (`SelectedPagesColumn.java`) dolarken, yükleme süresince satırda LOADING durumu gösterilir.

Yani beklemenin olası sebepleri: **büyük/karmaşık PDF'lerin parse süresi**, **aynı anda çok dosya eklenmesi (tek thread'de sıraya girer)**, ağ sürücüsü gibi yavaş diskler ya da sırada önceden eklenmiş uzun süren başka bir yükleme. Normal davranış; kalıcı olarak boş kalırsa dosyanın açılamadığını (WITH_ERRORS/ENCRYPTED) gösterir.