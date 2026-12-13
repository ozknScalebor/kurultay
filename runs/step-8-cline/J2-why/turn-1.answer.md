I'll investigate the pdfsam codebase to understand how the "Pages" column in the merge tool's selection table gets populated after adding a PDF.

Found the key components. Now let me read the loading pipeline files to understand the asynchronous behavior:

Let me examine the `PdfLoadController` (which schedules the loading on an executor) and how the table columns bind to the descriptor:

Now let me look at `IntColumn`, `SelectionTableRowData`, and `LoadingColumn` to complete the picture of how the UI binds to these values:

The picture is nearly complete. Let me verify the last details — what extra data the merge tool requests during load, and how `ObservableAtomicReference` notifies the UI:

I have the complete picture now. No code changes are needed — this is an "explain why" question, and I've verified the full loading pipeline in the codebase. Here's the answer:

## Kısa cevap

Bu gecikme bir hata değil, tasarımın doğal sonucu: **PDF'in sayfa sayısı dosyadan "ucuz" bir metadata olarak okunmuyor**. pdfsam, sayfa sayısını alabilmek için dosyayı arka planda **SAMBox ile baştan sona parse etmek** zorunda ve bu işlem **asenkron** (tek iş parçacıklı bir kuyrukta) yapılıyor. Parse bitince değer set ediliyor ve sütun o anda doluyor.

## Koda göre akış

1. **Satır anında eklenir ama `pages = 0`'dır.** `PdfDocumentDescriptor` oluşturulurken sayfa sayısı 0 ile başlar:
   - `D:\a\_temp\run-work\pdfsam\pdfsam\pdfsam-model\src\main\java\org\pdfsam\model\pdf\PdfDocumentDescriptor.java` (satır 54):
     ```java
     private final ObservableAtomicReference<Integer> pages = new ObservableAtomicReference<>(0);
     ```
   - `IntColumn.PAGES` ise değeri `> 0` değilse **boş string** çizer (`getTextValue`), o yüzden hücre boş görünür:
     - `pdfsam-ui-components\...\selection\multiple\IntColumn.java` (satır 49–54).

2. **Yükleme asenkron kuyruğa düşer.** Tablo `PdfLoadRequest` yayını yapar; `PdfLoadController` bunu alır ve gerçek işi **tek iş parçacıklı executor'a** verir:
   - `pdfsam-service\src\main\java\org\pdfsam\service\pdf\PdfLoadController.java` (satır 56 ve 79):
     ```java
     private final ExecutorService executor = Executors.newSingleThreadExecutor();
     ...
     executor.execute(() -> loadService.load(event.getDocuments(), ...));
     ```

3. **Asıl yavaş olan kısım: tam parse.** `DefaultPdfLoadService.load()` arka planda `PDFParser.parse(...)` çağırır — bu, xref ve sayfa ağacını içeren **belgenin tamamının SAMBox tarafından çözümlenmesi** demektir. `getNumberOfPages()` ancak bundan sonra anlamlı olur:
   - `pdfsam-service\...\DefaultPdfLoadService.java` (satır 80–83).

4. **Sayfa sayısı parse bittikten sonra set edilir.** `DefaultSAMBoxLoader.accept()`:
   ```java
   descriptor.pages(document.getNumberOfPages());   // DefaultSAMBoxLoader.java satır 43
   ```
   `pages` bir `ObservableAtomicReference` (observable value) olduğu için, `IntColumn.PAGES.getObservableValue(data)` üzerinden buna bağlı tablo hücresi **değişikliği anında yakalar** ve sütun o anda dolar. Durum ikonu da `Platform.runLater` ile FX thread'ine taşınır (REQUESTED → LOADING → LOADED); bu pencerede Loading sütunundaki döner ikon "bir şey yapılıyor" sinyali verir.

## Gecikmeyi uzatan etkenler

- **Tek iş parçacığı:** `newSingleThreadExecutor()` nedeniyle dosyalar **sırayla** parse edilir. Aynı anda 5–6 büyük PDF eklerseniz sonraki satırlar öncekilerin bitmesini bekler.
- **Dosya boyutu/karmaşıklık:** çok sayfalı, çok objeli ya da bozuk/xref'i girintili çıkıntılı (repaired) PDF'ler parse'te yavaş olur.
- **Disk hızı:** ağ sürücüsü, USB disk veya soğuk dosya önbelleği belirgin gecikme yaratır.
- **Şifreli dosyalar:** parola girilene kadar `ENCRYPTED` durumunda kalır ve Pages hiç dolmaz (parola girilince yeniden yükleme tetiklenir).
- Merge aracı ekstra veri (bookmark vb.) istemediği için (`Tool.requires()` varsayılanı `DEFAULT`) ekstra bir yavaşlama merge'e özgü değildir; aynı davranış Rotate/Extract gibi tüm çoklu seçim araçlarında da vardır.

**Özetle:** Sütun boş kaldığı sürece dosya arka planda SAMBox tarafından çözümleniyor; `descriptor.pages(...)` set edildiği anda observable binding sayesinde hücre doluyor. Gecikme = dosyanın parse süresi + (birden fazla dosya eklediyseniz) kuyruktaki sıra bekleme süresi.