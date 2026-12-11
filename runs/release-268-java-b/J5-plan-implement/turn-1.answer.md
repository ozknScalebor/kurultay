## Finding
Rotate aracının dosya tablosu, `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:48-53` içindeki `RotateSelectionPane` kurucusunda tanımlanıyor. Sütun listesi `new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, new PageRangesColumn(...), LongColumn.LAST_MODIFIED` şeklindedir; yani "Last modified" sütunu (`LongColumn.LAST_MODIFIED`, başlığı `i18n().tr("Modified")`, `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/LongColumn.java:85-127`) Rotate tablosuna `RotateSelectionPane` tarafından eklenmektedir.

`LongColumn.LAST_MODIFIED` yalnızca Rotate'a özgü değildir; `AlternateMixSelectionPane`, `ExtractSelectionPane` ve `MergeSelectionPane` de bu sütunu kullanıyor (grep sonucu: `pdfsam-tools/pdfsam-alternate-mix/.../AlternateMixSelectionPane.java:56`, `pdfsam-tools/pdfsam-extract/.../ExtractSelectionPane.java:47`, `pdfsam-tools/pdfsam-merge/.../MergeSelectionPane.java:53`). Bu nedenle enum sabiti ve `LongColumnTest` korunmalı, sadece Rotate panelinden çıkarılmalıdır.

## Goal
Rotate aracının dosya seçim tablosunda "Last modified" sütunu görünmeyecek; diğer araçların tabloları ve `LongColumn` API'si değişmeden kalacak.

## Steps
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` — `RotateSelectionPane(String ownerModule)` kurucusundaki sütun listesinden `LongColumn.LAST_MODIFIED` argümanı çıkarılacak. Bu, davranışın getirildiği tek yer (sütun listesini `MultipleSelectionPane`/`SelectionTable` aktaran nokta); `LongColumn` enum'unda `LAST_MODIFIED` silinmeyecek çünkü extract/merge/alternate-mix onu kullanıyor.
2. `pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsam/tools/rotate/RotateSelectionPaneTest.java` — yeni bir test eklenecek: `victim.table().getColumns()` üzerinden sütun sayısının 6 olduğu (`IndexColumn` + Loading + Name + Size + Pages + Page ranges) ve hiçbir sütun başlığının `i18n().tr("Modified")` ile eşleşmediği doğrulanacak. Bu, "Last modified sütunu kaldırıldı" gereksinimini somut sayı ve başlıkla sabitler.
3. Kullanımdan kalan kod/import temizliği: `RotateSelectionPane` içinde `LongColumn` hâlâ `LongColumn.SIZE` için kullanıldığı için importu kalır; `LongColumnTest` ve diğer araçların testleri değişmez (gerekçesi: `LAST_MODIFIED` başka modüllerde kullanılıyor).

## Checks
- Modül bazlı hızlı doğrulama: `mvn -pl pdfsam-tools/pdfsam-rotate -am test` (Rotate modülü testleri).
- Proje doğrulama komutları (kök dizinden, sırayla):
  - `mvn --batch-mode --update-snapshots -DskipTests verify`
  - `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify && mvn --batch-mode --update-snapshots verify`
- Not: Bu oturumda `run_command` aracı bulunmadığı için komutlar çalıştırılamadı; yukarıdaki komutlar uygulanacak değişiklik üzerinde çalıştırılmalıdır.

## Risks and open questions
- Risk düşük: yalnızca Rotate panelinin sütun listesi değişiyor; `SelectionTable` sütum başlıklarını/workspace kayıt anahtarlarını etkilemiyor (workspace kayıtları dosya yolu, şifre, range, step, reverse ile ilgili), dolayısıyla eski workspace'lerle uyumluluk bozulmaz.
- `pdfsam-i18n/po/pdfsam.pot` içinde "Modified" msgid'si bulunmadığından (pot dosyasında "Size"/"Pages" de yok) i18n kataloglarında güncelleme gerekmiyor; ayrıca `LongColumn.LAST_MODIFIED` başka araçlarda kullanıldığı için çeviriler kullanılmaya devam eder.