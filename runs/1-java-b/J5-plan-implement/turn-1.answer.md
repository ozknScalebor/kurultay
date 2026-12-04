### Durum: plan doğrulandı, uygulanmayı bekliyor (bu oturumda editör/komut aracı yok)

**Bulgular**
- "Modified" sütunu, Rotate aracının dosya tablosuna `RotateSelectionPane` kurucusunda açıkça veriliyor: `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:49-52` (`super(..., LongColumn.SIZE, IntColumn.PAGES, new PageRangesColumn(...), LongColumn.LAST_MODIFIED)`).
- `LongColumn.LAST_MODIFIED` (`pdfsam-ui-components/.../LongColumn.java:85-128`) alternate-mix, extract, merge paneleri ve ui-components testleri tarafından da kullanılıyor → enum'a dokunulmaz, yalnızca rotate kullanımı kaldırılır (`find_symbol` ile doğrulandı).
- Rotate modülünde `LAST_MODIFIED`/`LongColumn` referansı sadece bu üç satırda (grep); `LongColumn` import'u `LongColumn.SIZE` için kalır.

**Plan**
1. `RotateSelectionPane` kurucusundan `LongColumn.LAST_MODIFIED` argümanını sil (kalan sütunlar: IndexColumn + Loading + Name + Size + Pages + Page ranges = 6).
2. `RotateSelectionPaneTest`'e regresyon testi ekle: `victim.table().getColumns()` üzerinde `noneMatch(LongColumn.LAST_MODIFIED.getColumnTitle()::equals)` ve `assertEquals(6, getColumns().size())` — başlık sabit "Modified" yerine enum'dan çevrilmiş başlıkla karşılaştırılır, locale'den bağımsız.

**Doğrulama (uygulandığında)**: `mvn -pl pdfsam-tools/pdfsam-rotate -am verify` + tam `xvfb-run` verify komutları.

**Neden değişiklik yapılmadı**: Bu ortamda dosya düzenleme ve komut çalıştırma araçları sunulmadı; kod okumaları (RotateSelectionPane, RotateSelectionPaneTest, SelectionTable, SelectionTableColumn, LongColumn + grep/find_symbol) ile değişikliğin yeri, kapsamı ve güvenliği doğrulandı. Risk yok: yeni paket/bağımlılık yok, `module-info`/i18n/lisans belgeleri etkilenmez, workspace kayıt-geri yükleme sütunlardan bağımsız.