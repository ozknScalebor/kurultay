## Finding

**Nedeni:** Merge aracında bir PDF ekledikten sonra "Pages" sütunu bir süre boş kalıyor, sonra doluyor. Bu durum **normal ve tasarım gereğidir** - PDF dosyasının sayfa sayısının yüklenmesi asenkron bir işlemdir.

**Ayrıntılı akış (dosya:line referanslarıyla):**

1. **PDF eklendiğinde** (`PdfDocumentDescriptor` oluşturulur): `pages` alanı `ObservableAtomicReference<Integer>` ile **0** olarak başlatılır (pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java:54)

2. **LoadingColumn** loading status göstergesini (saat/loading ikonu) gösterir (pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/LoadingColumn.java:60-62)

3. **DefaultPdfLoadService** arka planda PDF'i parse eder (pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultPdfLoadService.java:80-83)

4. **DefaultSAMBoxLoader** sayfa sayısını okur ve `descriptor.pages(document.getNumberOfPages())` ile günceller (pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java:43)

5. **IntColumn.PAGES** sütunu `descriptor.pages()` observable'ını dinler (pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/IntColumn.java:44-46)

6. **getTextValue()** metodunda `item > 0` kontrolü yapılır - 0 veya negatif değerlerde **boş string** döner (pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/IntColumn.java:49-53)

**Sonuç:** PDF yüklenene kadar (LOADING durumunda) sayfa sayısı 0'dır, bu yüzden sütun boş görünür. PDF yüklendiğinde (LOADED durumunda) gerçek sayfa sayısı set edilir ve sütun dolur. Bu bir hata değil, asenkron yükleme tasarımının sonucudur.