## Cevap

Sayfa sayısı iki aşamada devreye giriyor; doğrudan PDF dosyasından **okuma işlemi** `pdfsam-service` katmanında yapılır, tablodaki sınıflar ise bu değeri `PdfDocumentDescriptor` üzerinden tüketir:

**1. Dosyadan fiilen okuma — `pdfsam-service`:**
- Seçim tablosuna bir dosya eklendiğinde `SelectionTable` bir `PdfLoadRequest` event'i yayınlar. Bu event'i `pdfsam-service` modülündeki PDF yükleme servisi (`org.pdfsam.pdf` paketi, `PdfLoadController` ve onun arka planda çalıştırdığı `LoadPdfAndSetupDescriptor`) asenkron olarak işler; SAMBox ile belgeyi açıp sayfa sayısını okur ve `PdfDocumentDescriptor.pages(int)` ile descriptor'a yazar. Sonuçlar `Platform.runLater` ile FX thread'ine taşınır (bkz. mimari özetinde "asynchronous PDF loading (metadata, bookmarks)" akışı).

**2. Descriptor'da tutulma — `pdfsam-model`:**
- `pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java`
  - `pages(int newValue)` — sayfa sayısını setter olarak saklar
  - `pages()` — sayfa sayısını `ObservableValue<Integer>` olarak dışa açar (UI buradan dinler)

**3. UI'da tüketilme — `pdfsam-ui-components`:**
- `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTableRowData.java` — `calculateSelectedPages()` metodu sayfa sayısını okur:
  ```java
  return descriptor.pages().getValue();
  ```
  Bu sınıf hem descriptor'un `pages()` property'sine hem de `pageSelection`'a listener ekler; sayfa sayısı veya seçim aralığı değiştiğinde `selectedPages` yeniden hesaplanır (`pdfsam-ui-components/src/test/java/org/pdfsam/ui/components/selection/multiple/SelectionTableRowDataTest.java` içindeki `selectedPagesRanges`, `selectedPagesNoRange` testleri bu davranışı doğrular).
- `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTable.java` — tabloyu oluşturan ve `PdfLoadRequest` ile satır ekleyen sınıf; her satır bir `SelectionTableRowData` sarmalar.

**Özet:** Sayfa sayısının dosyadan okunduğu yer `pdfsam-service` (LoadPdfAndSetupDescriptor/PdfLoadController), tablo satırında **okunup kullanıldığı** sınıf ise **`SelectionTableRowData`** (`descriptor.pages().getValue()` çağrısı ile) — değer `PdfDocumentDescriptor` üzerindeki `ObservableValue` üzerinden akar.