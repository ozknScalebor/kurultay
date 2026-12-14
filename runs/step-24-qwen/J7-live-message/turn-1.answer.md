İlgili kodu bulmak için önce Extract aracının dosya tablosunu araştırıyorum.

Şimdi Extract aracının seçim panelini inceliyorum:

Size sütunu `ExtractSelectionPane` yapıcısında `LongColumn.SIZE` olarak tanımlı. Şimdi bu panele bağlı testleri kontrol ediyorum:

Size sütununu kaldırmadan önce extract modülünde başka SIZE referansı olup olmadığını ve diğer araçlardaki benzer kullanımları kontrol ediyorum:

Yalnızca `ExtractSelectionPane.java` değişecek. Size sütununu kaldırıyorum:

Değişiklik tamam. Şimdi Bellekteki kayda göre (JDK 25 + `!ci-javafx-provided`) extract modülünü derleyip test ederek doğrulayacağım:

Maven JDK 25 üzerinde hazır. Şimdi extract modülünün testlerini çalıştırıyorum:

Toolchains dosyası gerekiyor (bellekteki kayıtta geçen `-t` parametresi). Yerel bir toolchains dosyası oluşturup öyle çalıştırıyorum:

Tamamlandı. Extract aracının dosya tablosundan Size sütununu kaldırdım ve doğruladım.

**Değişiklik** (`pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java:46`):

```java
// önce
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);
// sonra
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, IntColumn.PAGES,
        LongColumn.LAST_MODIFIED);
```

Extract aracının tablosu artık yalnızca Name, Pages ve Last Modified sütunlarını gösteriyor. `LongColumn` import'u duruyor çünkü `LongColumn.LAST_MODIFIED` hâlâ kullanılıyor; başka bir değişiklik gerekmedi (testlerde de sütun referansı yoktu). Diğer araçların (merge, rotate, alternate-mix) tablolarına bilerek dokunmadım.

**Doğrulama:** `mvn -pl pdfsam-tools/pdfsam-extract test` (JDK 25 toolchain + `-P "!ci-javafx-provided"`) — Tests run: 5, Failures: 0, Errors: 0. Pane'i kuran `ExtractSelectionPaneTest` dahil tüm testler geçti.