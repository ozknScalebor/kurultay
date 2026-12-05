## Plan

### Hedef
Rotate aracının dosya (çoklu seçim) tablosundan "Modified" (Last modified) sütununu kaldırmak.

### Tespit
Sütun listesini belirleyen tek yer `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` kurucusu (satır 48–53). `MultipleSelectionPane` → `SelectionTable` zinciri (SelectionTable.java:143) sütunları bu varargs'tan ekliyor; workspace save/restore (SelectionTable.java:649–689) dosya yolu/aralık/pace/reverse anahtarlarıyla çalıştığından sütun sayısına bağımlı değil.

### Adımlar
1. `RotateSelectionPane` kurucusundaki `super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE, new PageRangesColumn(...), LongColumn.LAST_MODIFIED)` çağrısından `LongColumn.LAST_MODIFIED` öğesini çıkar. `LongColumn` import'u kalır (`LongColumn.SIZE` hâlâ kullanılıyor).
2. Başka değişiklik yok: `LongColumn.LAST_MODIFIED` sabiti AlternateMix/Extract/Merge panelleri ve `LongColumnTest`/`SelectionTable*Test` testleri tarafından kullanılmaya devam ettiği için enum ve testleri yerinde kalır; ölü kod oluşmaz.

### Kontroller
- `mvn --batch-mode --update-snapshots -DskipTests verify`
- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify && mvn --batch-mode --update-snapshots verify` (özellikle `pdfsam-tools/pdfsam-rotate` ve `pdfsam-ui-components` modülleri).

### Risk
Yok — tek satırlık varargs elemanı çıkarımı; etki yalnızca tablonun görünen sütunları.