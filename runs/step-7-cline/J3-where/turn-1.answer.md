İlgili kodu bulmak için pdfsam kod tabanını inceleyeceğim.

Kilit sınıfları doğrulamak için akışı inceleyeyim: `SelectionTable` → `PdfLoadRequest` → `PdfDocumentDescriptor` → loader.

Zinciri tam olarak doğrulamak için `DefaultPdfLoadService` ve `PdfDocumentDescriptor` dosyalarına hızlıca göz atayım.

Soruyu yanıtladım; kod zincirini tamamen doğruladım. İşte cevap:

## Cevap: `DefaultSAMBoxLoader`

Seçim tablosuna eklenen bir PDF dosyasının **sayfa sayısı, `org.pdfsam.service.pdf.DefaultSAMBoxLoader` sınıfında okunur**:

**Dosya:** `D:\a\_temp\run-work\pdfsam\pdfsam\pdfsam-service\src\main\java\org\pdfsam\service\pdf\DefaultSAMBoxLoader.java` (satır 43)

```java
@Override
public void accept(PDDocument document, PdfDocumentDescriptor descriptor) {
    descriptor.pages(document.getNumberOfPages());  // <-- sayfa sayısı burada okunuyor
    ...
}
```

## Tam akış (doğrulanmış)

1. **`SelectionTable.onLoadDocumentsRequest(PdfLoadRequest)`** (`pdfsam-ui-components/.../selection/multiple/SelectionTable.java:539`) — Tabloya eklenen her PDF için bir `SelectionTableRowData` oluşturur; bu satır verisi bir `PdfDocumentDescriptor` sarar.

2. **`DefaultPdfLoadService.load(...)`** (`pdfsam-service/.../pdf/DefaultPdfLoadService.java:71`) — Belgeyi `PDFParser.parse(...)` (SAMBox) ile açar ve kayıtlı loader'ları çalıştırır.

3. **`DefaultSAMBoxLoader.accept(...)`** — SAMBox'ın `PDDocument.getNumberOfPages()` değerini okuyup `descriptor.pages(...)` ile `PdfDocumentDescriptor` içindeki `ObservableAtomicReference<Integer> pages` alanına yazar (`pdfsam-model/.../pdf/PdfDocumentDescriptor.java:54,97-107`).

4. **Tabloda gösterim** — Sayfa sayısı sütunu `IntegerColumn.IntColumn.PAGES` (`pdfsam-ui-components/.../selection/multiple/IntegerColumn.java`) üzerinden `descriptor.pages()` observable değerine bağlanır; ayrıca `SelectionTableRowData.pages()` satır verisi API'si de bunu kullanır.

Ek not: Loader'lar `pdfsam-gui/.../configuration/ServicesConfig.java:68` içinde bağlanır — `DefaultPdfLoadService`, `DefaultSAMBoxLoader` (meta veriler + sayfa sayısı) ve `BookmarksLevelSAMBoxLoader` (yer imleri) ile birlikte kullanılır. Sayfa sayısını okuyan sınıf yalnızca **`DefaultSAMBoxLoader`**'dır.