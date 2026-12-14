Plan (hiçbir şey değiştirilmedi):

**Tespitler**
- "Dönen aracı" = Rotate aracı; dosya tablosu `RotateSelectionPane.java` içinde kuruluyor.
- `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:49-52` — sütun listesi: `LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, PageRangesColumn, LongColumn.LAST_MODIFIED`.
- `LongColumn.LAST_MODIFIED` tanımı `pdfsam-ui-components\...\LongColumn.java:85` — merge, alternate-mix ve extract araçları da kullandığı için enum'dan **silinmeyecek**, sadece rotate'ten çıkarılacak.
- `RotateSelectionPaneTest.java` sütunlara referans vermiyor; test değişikliği gerekmez.

**Yapılacak değişiklik (tek dosya)**
1. `RotateSelectionPane.java:52` — `LongColumn.LAST_MODIFIED` argümanını listeden kaldır; son sütun `new PageRangesColumn(...)` olacak.
2. `RotateSelectionPane.java:25` — artık kullanılmayan `import org.pdfsam.ui.components.selection.multiple.LongColumn;` satırını sil.

**Doğrulama**
- `pdfsam-rotate` modülünü derle/test et (örn. `mvn -pl pdfsam-tools/pdfsam-rotate -am test`). Maven bağımlılıkları yerel depoda (~/.m2) cache'li değilse indirmeye çalışabilir — indirme yapmadan devam eder, sadece mevcut ortamda derlenip derlenmediğini raporlarım.

Onay verirsen uygulayayım mı?