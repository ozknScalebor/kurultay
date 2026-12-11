## Finding

**Yanıt: Pages sütunu, PDF arka planda okunup sayfa sayısı öğrenilene kadar bilinçli olarak boş kalıyor; sayı sonradan, tablo yeniden çizildiğinde doluyor.** Merge'e özgü bir hata değil, tüm çoklu seçim araçlarında (Extract, Rotate, Alternate mix) aynı akış var.

Akış ve kanıtlar:

1. **Satır, PDF okunmadan tabloya giriyor.** "Add" butonu `PdfLoadRequest` yayınlıyor (`pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTableToolbar.java:97-106`; sürükle-bırak da `FilesDropController` üzerinden aynı isteği üretiyor, `pdfsam-gui/src/main/java/org/pdfsam/gui/components/dnd/FilesDropController.java:84-89`). `SelectionTable.onLoadDocumentsRequest` (`.../selection/multiple/SelectionTable.java:538-554`, `priority = Integer.MIN_VALUE`, yani en son çalışan dinleyici) satırları hemen tabloya ekliyor.
2. **Sayfa sayısı 0 ile başlıyor ve 0 "boş" olarak çiziliyor.** `PdfDocumentDescriptor.pages` alanı 0 ile initialize ediliyor (`pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDocumentDescriptor.java:54`), `IntColumn.getTextValue` 0/null için boş string döndürüyor (`pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/IntColumn.java:49-54`). Yani "Pages" hücresi boş görünüyor.
3. **Gerçek sayfa sayısı ancak arka plan yüklemesi bitince bulunuyor.** `PdfLoadController` isteği tek iş parçacıklı bir executor'a veriyor (`pdfsam-service/src/main/java/org/pdfsam/service/pdf/PdfLoadController.java:76-80` → belgeler sırayla yükleniyor), `DefaultPdfLoadService.load` PDF'i `PDFParser.parse` ile okuyor (`.../service/pdf/DefaultPdfLoadService.java:71-97`) ve sayfa sayısı ancak `DefaultSAMBoxLoader.accept` içinde atanıyor (`.../service/pdf/DefaultSAMBoxLoader.java:43`). Gecikme = dosya boyutu + disk/parse süresi + kuyruktaki önceki belgeler.
4. **Ek bir katkı: sayfa sayısı FX thread dışında yazılıyor.** Durum değişimi `Platform.runLater` ile FX thread'ine taşınıyor (`DefaultPdfLoadService.fxMoveStatusTo`, satır 99-101), ama `descriptor.pages(...)` arka plan thread'inde çağrılıyor ve `ObservableAtomicReference.set` olayı çağıran thread'de tetikliyor (`pdfsam-model/src/main/java/org/pdfsam/model/ObservableAtomicReference.java:44-47`). Pages hücresinin değer fabrikası doğrudan bu observable'a bağlı (`.../selection/multiple/SelectionTableColumn.java:84-91`), `SelectionTableRowData` de aynı olayda FX property'si olan `selectedPages`'i güncelliyor (`.../selection/multiple/SelectionTableRowData.java:51`). Yani hücre güncellemesi FX thread dışında tetikleniyor; görünür dolma, tablonun FX thread'inden yeniden çizildiği anda (ör. LOADED durumu geldiğinde) gerçekleşiyor. Bu, "bir süre boş kalıp sonra dolması" davranışının gecikmeli kısmını açıklıyor.

Kesinlik: 1-3. maddeler için yüksek (kodda doğrudan görülüyor); 4. maddenin "görünür dolmanın gecikmesine katkısı" için orta-yüksek (olayın hangi thread'den tetiklendiği kesin, JavaFX'in bunu ne kadar gecikmeye çevirdiği sürüme göre değişebilir).

## Goal

Sayfa sayısı, arka plan yüklemesi bittiği anda FX thread'inde yayınlanacak; Pages hücresi beklemeden güncellenecek ve FX thread dışından JavaFX property'si değiştirme riski ortadan kalkacak. Sayının PDF parse edilmeden görünmesi ise asenkron yükleme tasarımı gereği mümkün değil.

## Steps

1. **`pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultPdfLoadService.java`** — `load` metodunda, `consumer.accept(document, current)` sonrasında sayfa sayısını FX thread'inde yayınlayan bir yardımcı metot ekle (mevcut `fxMoveStatusTo` deseniyle aynı: `Platform.runLater(() -> descriptor.pages(n))`). Çağrı sırası önemli: sayfa yayını, `fxMoveStatusTo(current, LOADED)` çağrısından **önce** yapılacak ki LOADED durumunda sayı hazır olsun. Parse yine arka plan thread'inde kalacak.
2. **`pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java:43`** — `descriptor.pages(document.getNumberOfPages())` çağrısını kaldır. Aksi halde değer hem arka plan thread'inde (olay tetikleyen) hem FX thread'inde yazılır ve sorun devam eder. Loader'ın diğer görevleri (versiyon, metadata) aynen kalır; `PdfLoader` implementasyonları sadece bu ikisi (`DefaultSAMBoxLoader`, `BookmarksLevelSAMBoxLoader`), ikincisi sayfa sayısına dokunmuyor.
3. **`pdfsam-service/src/test/java/org/pdfsam/service/pdf/DefaultSAMBoxLoaderTest.java:61-72`** — `accept` testinde sayfa sayısı artık loader'ın sorumluluğunda olmadığı için `assertEquals(2, descriptor.pages()...)` satırı kaldırılacak; kalan metadata assertleri aynen korunacak.
4. **`pdfsam-service/src/test/java/org/pdfsam/service/pdf/SAMBoxPdfLoadServiceTest.java`** — `load` testi (test PDF'i 2 sayfa) sayfa sayısının **FX thread'inde** yayınlandığını doğrulayacak: `descriptor.pages()` dinleyicisi içinde `Platform.isFxApplicationThread()` true olmalı, değer LOADED durumuna geçmeden önce 2'ye ulaşmalı (awaitility ile, mevcut `await().atMost(ofSeconds(2))` deseni kullanılarak). Somut sayı: 2 sayfa.

Kullanılmayan kalacak kod: `PdfDocumentDescriptor.pages(int)` imzası korunuyor (okuma tarafı — `IntColumn`, `SummaryTab`, `SingleSelectionPane` — etkilenmiyor); `DefaultPdfLoadService` içinde eklenen yardımcı dışında hiçbir şey kullanılmaz hale gelmiyor.

## Checks

- `mvn --batch-mode --update-snapshots -DskipTests verify`
- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify && mvn --batch-mode --update-snapshots verify`
- Hedefli testler: `mvn -pl pdfsam-service -am test` (tahmin) — `DefaultSAMBoxLoaderTest`, `SAMBoxPdfLoadServiceTest`.
- Not: Bu oturumda `run_command` aracı bulunmuyor; komutlar burada çalıştırılamadı, uygulayıcı tarafında çalıştırılmalı.

## Risks and open questions

- Sayfa sayısı yine de parse tamamlanmadan görünmeyecek; bu, asenkron yüklemenin doğal sonucu. "Anında" görünmesi istenirse sayının parse sırasında daha erken elde edilmesi gerekir (daha büyük değişiklik).
- `DefaultSAMBoxLoader`'ın "descriptor'ı doldur" sözleşmesi daraltılıyor; sayfa sayısı artık servis tarafından `PDDocument`'tan alınıyor. İleride başka bir `PdfLoader` sayfa sayısını set ederse aynı sorun o yerde tekrar eder.
- `Platform.runLater` kuyruğu sıralı olduğu için sayfa ve LOADED durumu aynı FX thread'inde sayfa önce güncellenecek şekilde ilerler; LOADED göstergesi sayıdan önce görünmez.