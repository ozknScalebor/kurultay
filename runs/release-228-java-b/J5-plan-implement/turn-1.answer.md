## Finding
Last modified sütunu, her aracın kendi seçim panelinin `MultipleSelectionPane` kurucusuna verdiği sütun listesinden geliyor. Rotate'te bu liste `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:48-53` içinde: `LoadingColumn`, `FileColumn.NAME`, `LongColumn.SIZE`, `IntColumn.PAGES`, `PageRangesColumn` ve sonda `LongColumn.LAST_MODIFIED` (52. satır). Sütun `ui-components` içinde koşullu değil; rotate paneli onu açıkça istiyor, dolayısıyla kaldırılacak yer bu kurucu çağrısı. `LongColumn` import'u kalmalı çünkü `LongColumn.SIZE` listede duruyor. Grep ile doğrulandı: rotate modülünde `LAST_MODIFIED` için tek kullanım bu satır. Merge, extract ve alternate-mix panelleri bu sütunu kendi kurucularında ayrıca veriyor; `LongColumn.LAST_MODIFIED` tanımı ve onun `ui-components` testleri (LongColumnTest, SelectionTableTest) başka tüketiciler olduğu için olduğu gibi kalacak. `RotateSelectionPaneTest` mevcut hâliyle sütun sayısına ya da belirli bir sütuna bağımlı değil; pane `new RotateSelectionPane(TOOL)` ile kurulup `victim.table()` üzerinden erişilebiliyor.

## Goal
Rotate aracının dosya tablosunda Last modified sütunu görünmez; diğer sütunlar (Loading, Name, Size, Pages, sayfa aralığı) ve diğer araçların tabloları olduğu gibi kalır.

## Steps
1. **`RotateSelectionPane` kurucusu (pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java)** – `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanını sil, `PageRangesColumn` son sütun kalsın:
   ```java
   super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
           IntColumn.PAGES,
           new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
   ```
   `LongColumn` import'u kalır (SIZE hâlâ kullanılıyor). Rotatete başka silinecek kullanım yok.
2. **`RotateSelectionPaneTest` (pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsam/tools/rotate/RotateSelectionPaneTest.java)** – davranışı sabitlemek için bir test ekle: `victim.table().getColumns()` üzerinde `getText()` değeri `LongColumn.LAST_MODIFIED.getColumnTitle()` metnine eşit sütun bulunmadığını doğrula. Mevcut `setUp` kurulumu (`new RotateSelectionPane(TOOL)`) yeterli; "yalnızca rotate'ten kalktı, Size/Pages kaldı" ayrımı bu testle netleşir.

## Checks
- `mvn --batch-mode --update-snapshots -DskipTests verify` (derleme yeşil mi)
- Rotate modülü testleri (yeni test dahil): `mvn -pl pdfsam-tools/pdfsam-rotate -am test`
- Tam doğrulama: `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify`

## Risks ve açık sorular
- Yok denecek kadar az: kaldırılan sütun `SelectionTable` kurucusuna (pdfsam-ui-components/.../SelectionTable.java:142-143) yalnızca eksik argüman olarak yansıyor; workspace kaydı (`saveStateTo`, SelectionTable.java:649) satır verisine dayanıyor, sütun adına değil — geri yükleme etkilenmez.