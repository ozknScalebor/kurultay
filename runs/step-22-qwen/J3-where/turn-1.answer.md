PDF dosyasının sayfa sayısının nerede okunduğunu bulmak için seçim tablosuyla ilgili sınıfları arayacağım.

`DefaultSAMBoxLoader` izini buldum; şimdi bu yükleyicinin kim tarafından çağrıldığını ve tabloya nasıl bağlandığını doğrulayayım.

Zinciri tamamlamak için tablonun "Pages" sütununun bu değeri nasıl gösterdiğini de hızlıca kontrol edeyim.

Sayfa sayısını okuyan sınıf **`DefaultSAMBoxLoader`**.

**Akış şöyle işliyor:**

1. Tabloya dosya eklendiğinde (`SelectionTableToolbar`'daki Add düğmesi, sürükle-bırak → `FilesDropController`, `OpenButton` vb.) bir `PdfLoadRequest` olayı yayınlanır.
2. `PdfLoadController` (`pdfsam-service`) bu olayı dinler ve `DefaultPdfLoadService`'i tetikler.
3. `ServicesConfig` (`pdfsam-gui`) servise yükleyicileri bağlar:
   ```java
   return new DefaultPdfLoadService(Arrays.asList(new DefaultSAMBoxLoader(), new BookmarksLevelSAMBoxLoader()));
   ```
4. Asıl okuma **`DefaultSAMBoxLoader.accept()`** içinde yapılır (`pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java:43`):
   ```java
   descriptor.pages(document.getNumberOfPages());
   ```
   SAMBox `PDDocument` üzerinden `getNumberOfPages()` çağrılır ve değer `PdfDocumentDescriptor`'a yazılır.

Tablo tarafında ise bu değer `IntColumn` (Pages sütunu) tarafından `data.descriptor().pages()` ile okunup satırda gösterilir.