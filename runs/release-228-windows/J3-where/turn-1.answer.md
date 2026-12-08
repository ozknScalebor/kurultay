PDF dosyasından sayfa sayısı **`DefaultSAMBoxLoader`** sınıfında okunur ve seçim tablosunda **`SelectionTableRowData`** tarafından kullanılır.

**Okuma noktası:** `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java`

```java
@Override
public void accept(PDDocument document, PdfDocumentDescriptor descriptor) {
    descriptor.pages(document.getNumberOfPages());   // sayfa sayısı SAMBox PDDocument'tan okunur
    descriptor.setVersion(getVersion(document.getVersion()));
    ...
}
```

**Akış:**
1. Kullanıcı dosya seçtiğinde/düşürdüğünde `PdfLoadRequest` yayınlanır; servis katmanı PDF'i SAMBox/Sejda ile açar.
2. `DefaultSAMBoxLoader`, `document.getNumberOfPages()` ile sayfa sayısını `PdfDocumentDescriptor`'a yazar (aynı anda sürüm ve meta verileri de yazılır).
3. `PdfDocumentDescriptor` (`pdfsam-model`) bu değeri gözlemlenebilir `ObservableValue<Integer> pages()` property'si olarak sunar.
4. Seçim tablosunun satır modeli **`SelectionTableRowData`** (`pdfsam-ui-components`) bu property'yi dinler:

```java
public SelectionTableRowData(PdfDocumentDescriptor descriptor) {
    this.descriptor = descriptor;
    pageSelection.addListener(v -> selectedPages.set(calculateSelectedPages()));
    descriptor.pages().addListener(v -> selectedPages.set(calculateSelectedPages()));
}
```

Yani sayfa sayısının asıl okunması servis katmanındaki `DefaultSAMBoxLoader` içinde yapılır; tabloda ise `SelectionTableRowData`, descriptor'ın `pages()` değerini gözlemleyerek "seçili sayfa" hesaplamasında kullanır (aralık boşsa tüm sayfa sayısı, doluysa seçili sayfa adedi). Bu ayrım, mimarideki katman disiplinine uygundur: PDF IO servis katmanında, UI yalnızca model üzerinden veri tüketir.