## Finding
Rotate aracının dosya tablosundaki "Last modified" (Modified) sütunu, `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:49-52` içindeki `super(...)` çağrısında en son argüman olarak verilen `LongColumn.LAST_MODIFIED`'den geliyor. Bu sütun `MultipleSelectionPane` → `SelectionTable` (pdfsam-ui-components/.../SelectionTable.java:143, `getColumns().add(c.getTableColumn())`) üzerinden tabloya ekleniyor. `LongColumn.LAST_MODIFIED` enum sabiti başka araçlarda da (merge, extract, alternate-mix) ve `LongColumnTest`/`SelectionTable*Test` testlerinde kullanıldığı için dokunulmayacak — görev yalnızca Rotate aracına özel.

## Goal
RotateSelectionPane tablosu `LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, PageRangesColumn` ile kurulacak; "Last modified" sütunu görünmeyecek.

## Steps
1. `RotateSelectionPane.java` satır 49-52'deki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanını kaldır; çağrı şöyle bitecek: `new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));`. `LongColumn` import'u kalır çünkü `LongColumn.SIZE` hâlâ kullanılıyor.
2. Hiçbir test değişikliği gerekmez: `RotateSelectionPaneTest` sütunları test etmiyor.

## Checks
- `mvn --batch-mode --update-snapshots -DskipTests verify` — derleme.
- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify` — TestFX dahil tüm testler; özellikle `RotateSelectionPaneTest` ve `LongColumnTest` yeşil kalmalı.

## Risks and open questions
Yok — tek argümanlık bir değişiklik; `LongColumn.LAST_MODIFIED` diğer araçlar ve ui-components testleri tarafından hâlâ kullanılmaya devam ediyor.