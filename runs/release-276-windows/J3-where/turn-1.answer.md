## Kısa Cevap

Seçim tablosuna eklenen PDF'in **sayfa sayısı model sınıfı `PdfDocumentDescriptor` üzerindeki `pages()` observable özelliğinden okunur**; bu değeri dolduran asıl okuma işlemi ise **servis katmanında `DefaultPdfLoadService`** (ve onun kullandığı SAMBox yükleyicileri) tarafından yapılır.

## Katmanlar halinde detay

**1. Model (sayaç özelliğinin sahibi)**
- `pdfsam-model/src/main/java/org/pdfsam/model/PdfDocumentDescriptor.java`
  - `pages()` → `ObservableValue<Integer>` (sayfa sayısı)
  - `loadingStatus()` → `PdfDescriptorLoadingStatus` (INITIAL → REQUESTED → LOADED / WITH_ERRORS / ENCRYPTED)
  - `getInformation(PdfMetadataFields...)` → sayfa sayısı dışındaki metadata (AUTHOR, KEYWORDS vb.)

**2. Servis (PDF'in açılıp sayfa sayısının okunduğu yer)**
- `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultPdfLoadService.java`
- `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java`
- `pdfsam-service/src/main/java/org/pdfsam/service/pdf/BookmarksLevelSAMBoxLoader.java`

Bu sınıflar SAMBox/Sejda ile PDF'i yükler, `document.getPages()` üzerinden sayfa sayısını alır ve `PdfDocumentDescriptor.pages()` özelliğine yazar. Mimari gereği **tool modülleri PDF I/O'su yapmaz**; yalnızca parametre üretip görevi task-execution katmanına devreder.

**3. Sunum (tablo bu değeri bağlar)**
- `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/...` içindeki tek/çoklu belge seçim tabloları, dosya seçildikten sonra oluşturulan `PdfDocumentDescriptor`'ın `pages()` özelliğine bağlanır; tablo PDF'i kendisi okumaz.

## Test referansı

`pdfsam-service/src/test/java/org/pdfsam/service/pdf/SAMBoxPdfLoadServiceTest.java` bu akışı doğruluyor:

```java
victim.load(toLoad, RequiredPdfData.DEFAULT);
await().atMost(ofSeconds(2))
        .until(() -> PdfDescriptorLoadingStatus.LOADED == descriptor.loadingStatus().getValue());
assertEquals(2, item.pages().getValue().intValue());   // sayfa sayısı okuması
assertEquals("Me", item.getInformation(PdfMetadataFields.AUTHOR));
```

Yani özetle: **sayfa sayısı "okunur" kısmı `pdfsam-service` içindeki `DefaultPdfLoadService` + SAMBox loader'larıdır; tabloya/UI'a taşınan ve gözlemlenen değer ise `pdfsam-model`'deki `PdfDocumentDescriptor.pages()` özelliğidir.**