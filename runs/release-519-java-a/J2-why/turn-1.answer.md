Normal bir davranış; sayfa sayısı arka planda PDF aslında okunduktan sonra dolduğu için boş görünüyor. Akış şöyle:

1. **Satır hemen eklenir ama sayfa bilgisi henüz yok.** Dosya eklenince satır tabloya anında düşer; `PdfDocumentDescriptor` sayfa sayısı 0 ile başlar (pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java:54) ve Pages sütunu 0'ı boş metin olarak çizer (pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/IntColumn.java:49-54).

2. **Sayfa sayısı belge tamamen parse edilince dolar.** `PdfLoadController`, `PdfLoadRequest`'i tek iş parçacıklı bir executor'a koyar (pdfsam-service/src/main/java/org/pdfsam/service/pdf/PdfLoadController.java:56); `DefaultPdfLoadService` belgeyi SAMBox ile baştan sona ayrıştırır (pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultPdfLoadService.java:80-83), loader sayfa sayısını descriptor'a yazar, `LOADED` durumu `Platform.runLater` ile UI'a iletilir.

Yani boş kalma süresi = PDF'in ayrıştırılma süresi. Uzun olmasının tipik nedenleri:

- Büyük/karmaşık PDF (yüzlerce sayfa, çok nesne, bozuk/iyi olmayan xref vb.) — merge aracı sayfa sayısı, versiyon, bilgi sözlüğü gibi tüm veriyi istediği için belgenin tamamı okunur.
- Dosyanın yavaş bir diskte veya ağ paylaşımında olması.
- Aynı anda birden çok dosya eklenmesi: executor tek thread'li olduğu için dosyalar **sırayla** yüklenir; kuyruğun önündeki büyük dosya, arkadakilerin Pages sütununu da geciktirir.
- Şifreli dosya: parola girilene kadar `ENCRYPTED` durumunda kalır ve sayfa sayısı hiç dolmaz.

Bu sırada satırın ilk sütunundaki `LoadingColumn` spinner döner; dolması tasarım gereği asenkron, bir hata belirtisi değil.