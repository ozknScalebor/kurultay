Sayfa sayısı, **`org.pdfsam.model.pdf.PdfDocumentDescriptor`** sınıfında okunur. Bu sınıf, **`pdfsam-model`** modülündedir (`pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java`) ve belgeye ait bilgileri bir `PAGES_NUMBER` özelliği (property) ile `getPagesNumber()` metodu üzerinden sunar.

**Akış şu şekilde işler:**

1. Seçim tablosuna bir dosya eklendiğinde bir `PdfLoadRequest` olayı yayınlanır ve olaya `PdfDocumentDescriptor.newDescriptorNoPassword(...)` ile oluşturulan bir descriptor eklenir (bu kullanım, birleşik testlerde de görülebilir).
2. `SelectionTable` (`pdfsam-ui-components` modülü, `selection/multiple` paketi) bu olayı dinler ve her descriptor'ı bir `SelectionTableRowData` nesnesine sarıp tablo satırına dönüştürür.
3. Tablodaki sayfa sayısı sütunu (`IntColumn.PAGES`) bu satır verisindeki descriptor üzerinden değeri görüntüler; yani UI sütunu yalnızca gösterimi yapar, fiilen okuma model katmanındaki `PdfDocumentDescriptor`'da gerçekleşir.

**Belirsizlik notu:** Bağlamda sayfa sayısının PDF'in fiilen açılıp ayrıştırılmasıyla (SAMBox ile) arka planda hangi yük görevi/servis sınıfı içinde hesaplandığı tam olarak doğrulanamamıştır; ancak descriptor'ın (`PdfDocumentDescriptor`) bu değeri tutan ve tabloya sağlayan sınıf olduğu, proje yapısı ve test kullanımlarıyla tutarlıdır.