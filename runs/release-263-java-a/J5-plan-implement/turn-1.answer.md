## Finding
Rotate aracının dosya tablosundaki "Last modified" sütunu, `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:48-53` içindeki `super(...)` çağrısında son argüman olarak verilen `LongColumn.LAST_MODIFIED` sütunudur (kolon başlığı i18n ile "Modified"). `MultipleSelectionPane` (`pdfsam-ui-components/.../MultipleSelectionPane.java:56-63`) verilen sütunları `SelectionTable`'e ekler, tabloya ayrıca bir `IndexColumn` eklenir (`SelectionTable.java:142-143`).

`LongColumn.LAST_MODIFIED` yalnızca Rotate'da değil, `AlternateMixSelectionPane.java:56`, `ExtractSelectionPane.java:47` ve `MergeSelectionPane.java:53` içinde de kullanılıyor; bu yüzden paylaşılan `LongColumn` enum'unda ve i18n "Modified" metninde değişiklik gerekmiyor.

## Goal
Rotate aracının seçim tablosunda "Last modified" sütunu görünmez olacak; diğer araçların tabloları ve çalışma alanı (workspace) kayıt/geri yükleme davranışı değişmeyecek.

## Steps
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` – `RotateSelectionPane(String ownerModule)` kurucusunun `super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, new PageRangesColumn(...), LongColumn.LAST_MODIFIED)` çağrısından `LongColumn.LAST_MODIFIED` argümanı çıkarılacak. `LongColumn.SIZE` kullanıldığı için `LongColumn` import'u kalır; başka hiçbir dosya bu modülde `LAST_MODIFIED` kullanmıyor, dolayısıyla modül içinde kullanılmayan import/member oluşmaz.
2. `pdfsam-ui-components` tarafında `LongColumn.LAST_MODIFIED` ve `LongColumnTest` aynen bırakılacak (diğer araçlar kullanıyor); i18n "Modified" metni de kullanımda kaldığı için `pdfsam-i18n/po/pdfsam.pot` ve `.po` dosyalarında değişiklik yapılmayacak.
3. `pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsam/tools/rotate/RotateSelectionPaneTest.java` – mevcut `RotateSelectionPane` kurulumunu kullanan yeni bir test eklenecek: `victim.table().getColumns()` listesinde 6 sütun (Index + Loading + Name + Size + Pages + Page ranges) bulunduğu ve hiçbir sütun başlığının `i18n().tr("Modified")` ile eşleşmediği somut sayılarla doğrulanacak (kaldırma öncesi 7 sütun).

## Checks
- `mvn --batch-mode --update-snapshots -DskipTests verify`
- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify && mvn --batch-mode --update-snapshots verify`
- Hedefli test: `mvn -pl pdfsam-tools/pdfsam-rotate -am test -Dtest=RotateSelectionPaneTest` (yeni sütun sayısı/başlık kontrolü).
- Not: bu oturum plan modunda olduğu için komutlar çalıştırılamadı; yukarıdaki doğrulama uygulanacak değişiklik üzerinde yürütülmelidir.

## Risks and open questions
- Risk düşük: `SelectionTable.saveStateTo/restoreStateFrom` (`SelectionTable.java:649-689`) sütun indeksine değil `id + input.<i>` anahtarlarına dayandığı için eski workspace dosyalarının geri yüklenmesi etkilenmez.
- "Last modified" ifadesi, kodda başlığı "Modified" olan `LongColumn.LAST_MODIFIED` sütunu olarak yorumlandı; başka bir "last modified" gösterimi Rotate modülünde bulunmuyor.