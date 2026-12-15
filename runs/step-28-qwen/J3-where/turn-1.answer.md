Seçim tablosuyla ilgili sınıfları arayayım.

`DefaultSAMBoxLoader` buldum, içeriğine bakayım.

Sayfa sayısı okuma zincirini de doğrulamak için yükleyiciyi çağıran servise hızlıca bakayım.

Sayfa sayısı **`DefaultSAMBoxLoader`** sınıfında okunuyor.

- `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java:43`
  ```java
  descriptor.pages(document.getNumberOfPages());
  ```

Akış şöyle işliyor:

1. PDF seçim tablosuna eklenince `PdfLoadController` (`pdfsam-service`), `DefaultPdfLoadService.load()`'u arka planda çağırır.
2. `DefaultPdfLoadService`, belgeyi SAMBox ile açıp kayıtlı `PdfLoader` implementasyonlarına (burada `DefaultSAMBoxLoader`) devreder.
3. `DefaultSAMBoxLoader.accept()` açılan `PDDocument` üzerinden `getNumberOfPages()` ile sayfa sayısını okur ve `PdfDocumentDescriptor`'a yazar; tablo (`SelectionTable`, pdfsam-ui-components) bu değeri descriptor'dan gösterir.

Not: Bu makinede Maven derlemesi yapılamıyor (eksik `com.soberlemur:soberlemur-parent:1.0.26` parent POM'u), ancak bu yalnızca okuma/inceleme sorusuydu; doğrulama gerektiren bir değişiklik yapılmadı.