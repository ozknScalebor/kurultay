Plan – henüz hiçbir şeyi değiştirmedim:

**Sütunun kaynağı**
- Rotate aracının dosya tablosu, `RotateSelectionPane` içinde `MultipleSelectionPane`'e iletilen sütunlarla kuruluyor. "Last modified" sütunu, `super(...)` çağrısındaki `LongColumn.LAST_MODIFIED` (pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:52).

**Yapılacak değişiklik (tek dosya)**
1. `RotateSelectionPane` constructor'ında `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanını kaldır; böylece tablo `LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, PageRangesColumn` ile kalır.
2. Böylece kullanılmayan kalacak `import org.pdfsam.ui.components.selection.multiple.LongColumn;` satırını (25. satır) sil.

**Test etkisi**
- `RotateSelectionPaneTest` sütuna doğrudan referans vermiyor, test değişikliği gerekmiyor.
- Sütunun tanımı (`LongColumn.LAST_MODIFIED`, pdfsam-ui-components) merge, extract ve alternate-mix araçlarında da kullanılıyor – onlara dokunmuyorum, enum kalacak.

**Doğrulama**
- Maven ile rotate modülünün testlerini çalıştıracağım: `mvn -pl pdfsam-tools/pdfsam-rotate -am test` (bağımlı modüllerin derlenmesi için `-am`). Maven/JDK ortamda yoksa kurulum yapmadan, elimden gelenle devam edip durumu bildireceğim.

Onaylarsan değişikliği uygulayacağım.