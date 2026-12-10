## Goal
Rotate aracının dosya seçim tablosunda "Modified" (Last modified) sütunu görünmesin; diğer araçların (merge, extract, alternate-mix) tabloları değişmesin.

## Steps
1. **`pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` — kurucu (48–52. satırlar):** `super(ownerModule, false, false, ...)` çağrısına geçirilen sütun listesinden `LongColumn.LAST_MODIFIED` kaldırılır. Kalan liste: `new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, new PageRangesColumn(...)`. `LongColumn` import'u silinmez çünkü `LongColumn.SIZE` hâlâ kullanılıyor.
   Bu, sütunun eklendiği tek yer: tabloya sütunlar sadece kurucudan geçiyor (`MultipleSelectionPane` → `SelectionTable` kurucusu, `SelectionTable.java:143`'te `c.getTableColumn()` ile ekleniyor); rotate tablosuna başka hiçbir yer sütun eklemez. Sütunlar workspace'e kaydedilmediği için (`SelectionTable.saveStateTo`, 649. satır) geri yükleme etkisi yoktur.
2. **`pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsam/tools/rotate/RotateSelectionPaneTest.java` — yeni test `noLastModifiedColumn()`:** değişikliği somut sayıyla sabitler:
   - `assertEquals(6, victim.table().getColumns().size())` (Index + Loading + Name + Size + Pages + PageRanges; IndexColumn `SelectionTable.java:142`'de otomatik ekleniyor),
   - `assertTrue(victim.table().getColumns().stream().noneMatch(c -> LongColumn.LAST_MODIFIED.getColumnTitle().equals(c.getText())))` — `getColumnTitle()` üzerinden karşılaştırma locale'den bağımsızdır ("Modified" sabiti yerine).
3. `LongColumn.java` ve `LongColumnTest.java` **değiştirilmez**: `LAST_MODIFIED` enum sabiti hâlâ merge/extract/alternate-mix panellerinde kullanılıyor.

## Checks
- Modül testi: `mvn -pl pdfsam-tools/pdfsam-rotate -am --batch-mode --update-snapshots verify` (yeni test dahil).
- Tam doğrulama: `mvn --batch-mode --update-snapshots -DskipTests verify`, ardından GUI testleri için `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify && mvn --batch-mode --update-snapshots verify`.

## Risks and open questions
- Yok denecek kadar az: yeni testteki "6" sayısı `IndexColumn`'ın `SelectionTable` tarafından otomatik eklenmesine dayanır; ileride tabloya otomatik sütun eklenirse test güncellenmelidir.