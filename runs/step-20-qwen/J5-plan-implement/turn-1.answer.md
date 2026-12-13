Rotasyon aracının dosya tablosunu inceleyip plan hazırlayacağım — önce ilgili kodu bulayım.

İlgili dosyayı buldum. Şimdi `RotateSelectionPane`'i ve referans olması açısından (çalışma alanında değiştirilmiş) `MergeSelectionPane`'i okuyorum.

`MergeSelectionPane` çalışma alanında zaten değiştirilmiş — muhtemelen Merge için aynı işlem yapılmış. Referans olması için git diff'ine bakıyorum ve `RotateSelectionPaneTest`'i kontrol ediyorum.

Şimdi planı netleştirmek için paylaşılan `MultipleSelectionPane` kurucusuna hızlıca bakıyorum (sütunların nasıl aktarıldığını ve LAST_MODIFIED'a başka bir yerden bağımlılık olup olmadığını doğrulamak için).

Plan için son bir kontrol: sütun genişlikleri kalıcı olarak saklanıyor mu (sütun kaldırmanın tercih dosyalarına etkisi) — `SelectionTable`'a hızlı bakış.

İnceleme tamam — hiçbir şey değiştirmedim. İşte plan:

## Rotate aracının dosya tablosundan "Last modified" sütununu kaldırma planı

### Durum tespiti
- Rotate'in dosya tablosu `RotateSelectionPane` kurucusunda, `MultipleSelectionPane`'e aktarılan sütun listesiyle tanımlanıyor. Liste şu an şöyle: `LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, PageRangesColumn, LongColumn.LAST_MODIFIED`.
- Çalışma alanında `MergeSelectionPane` için zaten aynı türde bir değişiklik yapılmış (orada `SIZE` ve `LAST_MODIFIED` kaldırılmış) — Rotate'e uygulayacağım değişiklik aynı kalıpta olacak.
- "Last modified" sütunu AlternateMix ve Extract araçlarında da kullanılıyor; onlara **dokunmuyorum**, kapsamı yalnızca Rotate.
- Sütun genişlikleri kullanıcı tercihi olarak saklanmıyor (yalnızca sabit `prefWidth` değerleri var), bu yüzden kaldırmanın tercihler/migrasyon tarafı yok.

### Değişiklik (tek dosya)
**`pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java`**
1. Kurucudaki `super(...)` çağrısından sondaki `LongColumn.LAST_MODIFIED` argümanını kaldır. Sonuç:
   ```java
   super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
           IntColumn.PAGES,
           new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
   ```
2. `LongColumn` import'u **kalacak** — `LongColumn.SIZE` hâlâ kullanımda.

Not: Yalnızca "Last modified" istendi; `LongColumn.SIZE` (Size sütunu) listede kalıyor. Size'ın da kaldırılmasını istersen plana eklerim.

### Testler
- `RotateSelectionPaneTest` sütunlara dair bir varsayımda bulunmuyor; Merge tarafında da test değişikliği yapılmamış. Test değişikliği gerekmiyor.

### Doğrulama
Bu makinede Maven derlemesi için bilinen ayarlarla (JDK 25 JAVA_HOME + `-P "!ci-javafx-provided"` + `-Dmaven.antrun.skip=true`) rotate modülünün testlerini çalıştıracağım:
```
set "JAVA_HOME=C:\hostedtoolcache\windows\Java_Temurin-Hotspot_jdk\25.0.5-100000002.0\x64" && mvn -pl pdfsam-tools/pdfsam-rotate test -P "!ci-javafx-provided" -Dmaven.antrun.skip=true
```

Onay verirsen değişikliği uygulayıp testleri çalıştırırım.