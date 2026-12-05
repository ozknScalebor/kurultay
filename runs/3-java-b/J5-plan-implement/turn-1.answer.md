## Finding
"Last modified" sütunu rotate aracının dosya tablosuna `RotateSelectionPane` kurucusundaki `super(...)` çağrısında geçen `LongColumn.LAST_MODIFIED` ile ekleniyor (pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:52). Sütunlar `MultipleSelectionPane` → `SelectionTable` kurucusuna variadic aktarılıyor (SelectionTable.java:142-143).

## Goal
Rotate tablosundan "Modified" sütunu kaldırılsın; diğer sütunlar ve diğer araçlar etkilenmesin.

## Steps
1. `RotateSelectionPane` (pdfsam-rotate) kurucusunda `LongColumn.LAST_MODIFIED` argümanını ve sonda kalan virgülü sil; kalan sütun sırası: `LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, PageRangesColumn`. `LongColumn.SIZE` kullanımda kaldığı için `LongColumn` import'u kalır.
2. Önerilen test: `RotateSelectionPaneTest`'e `assertEquals(6, victim.table().getColumns().size())` eklenerek sütun sayısı somut biçimde sabitlenir (index sütunu + 5 sütun).
3. `LongColumn.LAST_MODIFIED` enum sabiti silinmez: `AlternateMixSelectionPane:56`, `ExtractSelectionPane:47`, `MergeSelectionPane:53` ve ui-components testleri hâlâ kullanıyor. Workspace kaydı sütun düzeni saklamadığından (SelectionTable.saveStateTo/restoreStateFrom, 649-689 satırlar) eski workspace'ler etkilenmez.

## Checks
- `mvn --batch-mode --update-snapshots -DskipTests verify`
- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify`
- `mvn --batch-mode --update-snapshots verify`
- Hedefli (guess): `mvn -pl pdfsam-tools/pdfsam-rotate -am verify`

## Risks and open questions
Yok: tek satırlık sütun çıkarımı; workspace formatı, toolbar davranışı ve `LongColumn` sabiti diğer kullanıcılarıyla aynen kalıyor.