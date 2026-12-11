## Finding

- Rotate aracının dosya tablosundaki sütunlar `RotateSelectionPane` kurucusunun `MultipleSelectionPane`/`SelectionTable`'a geçirdiği sütun listesinden belirleniyor: `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:49-52` içinde `LongColumn.LAST_MODIFIED` da bu listeye ekleniyor.
- `SelectionTable` verilen sütunların tamamını tabloya ekliyor (`pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTable.java:142-143`); "Modified" başlığı `LongColumn.LAST_MODIFIED`'dan geliyor (`pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/LongColumn.java:85-89`).
- `LongColumn.LAST_MODIFIED` yalnızca Rotate'a özel değil: Merge (`MergeSelectionPane.java:53`), Extract (`ExtractSelectionPane.java:47`) ve Alternate mix (`AlternateMixSelectionPane.java:56`) de kullanıyor; ayrıca `pdfsam-ui-components` testleri (`LongColumnTest`, `SelectionTableTest`, `SelectionTableWithoutDuplicateTest`, `SelectionTableWithoutMoveTest`) buna bağlı. Bu nedenle enum sabiti ve ilgili testler korunmalı, sadece Rotate'ın sütun listesinden çıkarılmalı.
- Workspace durumu sütun listesini saklamıyor (`SelectionTable.saveStateTo` yalnızca satır verilerini yazıyor, `SelectionTable.java:649-662`), dolayısıyla sütunun kaldırılması mevcut workspace'lerin yüklenmesini bozmaz.

## Goal

Rotate aracının dosya tablosunda "Modified" (Last modified) sütunu görünmez olacak; diğer araçların tabloları ile `LongColumn.LAST_MODIFIED` sabiti değişmeden kalacak.

## Steps

1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` — kurucudaki sütun listesinden `LongColumn.LAST_MODIFIED` çıkarılacak; liste `new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, new PageRangesColumn(...)` ile sınırlanacak. `LongColumn` import'u silinmeyecek (`LongColumn.SIZE` hâlâ kullanılıyor). Değişiklikten sonra kullanımsız kalan sembol yok: `LongColumn.LAST_MODIFIED` başka araçlarda ve `pdfsam-ui-components` testlerinde kullanılmaya devam ediyor.
2. `pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsam/tools/rotate/RotateSelectionPaneTest.java` — mevcut `JavaFxThreadInitializeExtension` kullanan teste yeni bir test eklenecek: Rotate tablosunun sütun sayısının 6 olduğu (`#` index, Loading, Name, Size, Pages, Page ranges) ve hiçbir sütun başlığının `i18n().tr("Modified")` ile eşleşmediği doğrulanacak; böylece istenen davranış somut sayılarla sabitlenmiş olacak.

## Checks

- `mvn --batch-mode --update-snapshots -DskipTests verify` (derleme kontrolü)
- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify && mvn --batch-mode --update-snapshots verify` (UI testleri ve tam doğrulama)
- İsteğe bağlı hızlı kontrol: `mvn -pl pdfsam-tools/pdfsam-rotate -am verify`

Not: Bu oturumda dosya düzenleme ve komut çalıştırma araçları bulunmadığı için değişiklik uygulanamadı ve doğrulama komutları çalıştırılamadı; yukarıdaki komutlar uygulama sonrasında yürütülmelidir.