# Hedef
Rotate aracının dosya seçim tablosundan "Modified" (Last modified) sütunu kaldırılacak; diğer araçların tabloları ve `LongColumn` enum'ı olduğu gibi kalacak.

# Keşif
Sütun tabloya tek bir yerden giriyor: `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:49-52` — `MultipleSelectionPane` super kurucusuna `LongColumn.LAST_MODIFIED` verilmiş. `LongColumn.LAST_MODIFIED`'ın başlığı `i18n().tr("Modified")` (`LongColumn.java:85-88`). Enum'ın diğer kullanımları merge (`MergeSelectionPane.java:53`), extract (`ExtractSelectionPane.java:47`) ve alternate-mix (`AlternateMixSelectionPane.java:56`) ile testlerde (`LongColumnTest`, `SelectionTable*Test`) olduğu için enum ve onun testleri dokunulmadan kalmalı.

# Adımlar
1. **`RotateSelectionPane` kurucusu** (`RotateSelectionPane.java`): super çağrısından `LongColumn.LAST_MODIFIED` bağımsız değişkenini ve önceki bağımsız değişkenin (satır 51) sondaki virgülünü sil. `LongColumn` import'u kalıyor, çünkü `LongColumn.SIZE` hâlâ kullanılıyor. Başka temizlik gerekmez: pane'de LAST_MODIFIED'a başka referans yok; workspace kaydı sütunlardan bağımsız (`SelectionTable.saveStateTo` yalnızca `input.N`, `input.range.N`, `input.step.N`, `input.reverse.N` anahtarları yazar), dolayısıyla kayıtlı çalışma alanları bozulmaz.
2. **Davranışı sabitleyen test** (`RotateSelectionPaneTest.java`): pane kurulduktan sonra tablo sütunlarını doğrulayan bir test ekle — `assertEquals(6, victim.table().getColumns().size())` (`#` dizin sütunu + File + Size + Pages + sayfa aralıkları + yükleme durumu; kaldırma öncesi 7 idi) ve `assertTrue(victim.table().getColumns().stream().noneMatch(c -> i18n().tr("Modified").equals(c.getText())))`. Başlığı üretim koduyla aynı `i18n().tr("Modified")` çağrısıyla karşılaştırmak testi locale bağımsız kılar. Test dosyasına `static import org.pdfsam.i18n.I18nContext.i18n` eklenir (JUnit5/TestFX kurulumu zaten mevcut, `@ExtendWith(JavaFxThreadInitializeExtension.class)`).
3. JPMS/POM tarafı değişmiyor: hiçbir bağımlılık eklenmiyor/çıkarılmıyor, `module-info.java` güncellemesi gerekmez.

# Kontroller
- `mvn --batch-mode --update-snapshots -DskipTests verify`
- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify && mvn --batch-mode --update-snapshots verify`
- Yeni sütun testi `RotateSelectionPaneTest` içinde koşar; mevcut `RotateSelectionPaneTest` testleri (apply davranışı) ve ui-components modülündeki `LongColumnTest`/`SelectionTable*Test` değişmeden geçmeli.

# Riskler ve açık sorular
- Risk beklenmiyor: `LAST_MODIFIED` sütununu kullanan tek araç rotate; parametre üretimi (apply/RotateParametersBuilder) ve workspace anahtarları sütunlardan etkilenmiyor. Not: "Last modified" başlıklı sütunun UI'daki etiketi "Modified" olarak çevrili; kaldırılan budur.