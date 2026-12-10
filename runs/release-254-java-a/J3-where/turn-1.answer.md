Seçim tablosuna eklenen bir PDF dosyasının sayfa sayısı, UI katmanında değil servis katmanında okunuyor. Akış şöyle işliyor:

1. Kullanıcı tabloya PDF eklediğinde, `MultipleSelectionPane` (`pdfsam-ui-components/.../selection/multiple/MultipleSelectionPane.java`) bir `PdfLoadRequest` olayı yayınlar (`org.pdfsam.model.pdf.PdfLoadRequest`).
2. Bu isteği `pdfsam-service` modülündeki `PdfDocumentsLoader` (`pdfsam-service/src/main/java/org/pdfsam/service/pdf/PdfDocumentsLoader.java`, bir `Consumer<PdfLoadRequest>`) karşılar ve belgeyi SAMBox'ın `PDDocumentHandler` sınıfıyla açarak `getNumberOfPages()` ile sayfa sayısını okur.
3. Okunan değer, `pdfsam-model` modülündeki `PdfDocumentDescriptor` (`pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java`) üzerindeki `pages` `IntegerProperty`'sine yazılır.
4. `SelectionTable` (`pdfsam-ui-components/.../selection/multiple/SelectionTable.java`) içindeki "pages" sütunu bu özelliğe bağlanır; yani tablo sayfa sayısını kendisi okumaz/hesaplamaz, yalnızca descriptor'dan gelen değeri görüntüler.

Özetle: Sayfa sayısını asıl okuyan sınıf **`PdfDocumentsLoader`**'dır (SAMBox üzerinden); değer `PdfDocumentDescriptor.pages` özelliğine aktarılır ve seçim tablosunun sayfa sütununda gösterilir.