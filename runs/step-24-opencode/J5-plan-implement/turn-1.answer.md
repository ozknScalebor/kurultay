Plan (henüz hiçbir şeyi değiştirmiyorum):

**Değiştirilecek dosya (tek yer):** `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java`

1. **Satır 49–52:** `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanını kaldır. Sıra şöyle kalır: `LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, new PageRangesColumn(...)`.
2. **Satır 25:** Artık kullanılmayan `import org.pdfsam.ui.components.selection.multiple.LongColumn;` satırını sil (`LongColumn.SIZE` kalıyorsa import gerekli — kalsın, sadece `LAST_MODIFIED` referansı gider; import kullanımda kaldığı için **silinmeyecek**).

**Dikkat / kapsam dışı olanlar:**
- `LongColumn.LAST_MODIFIED` ortak bir enum; merge, alternatemix, extract gibi diğer araçlar da kullanıyor → `LongColumn.java`'ya dokunulmayacak.
- `RotateSelectionPaneTest.java` sütunlara referans vermiyor → test değişikliği gerekmiyor; `pdfsam-ui-components` testlerindeki `LAST_MODIFIED` kullanımları diğer panellere ait, etkilenmez.

**Doğrulama:** `pdfsam-rotate` modülünün testlerini çalıştır (örn. `mvn -pl pdfsam-tools/pdfsam-rotate -am test`).

Onaylarsan uygularım.