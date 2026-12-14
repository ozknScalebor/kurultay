The file tables are the `SelectionTable`s in the tools that use `MultipleSelectionPane` (merge, rotate, alternate-mix, extract; split/backpages tools use a single-file field with no table). I'll add a `Folder` column to those.

Now adding the column to the four tools' selection panes:

Now the tests:

The project needs Java 25 (`<release>25</release>` in pom.xml) but `mvn` runs on JDK 17. Let me check if a newer JDK is already on this machine:

JDK 25 exists on the machine. I'll point this one build at it (single-command env var, no machine changes) and run the relevant tests. First, a quick look at how the pane tests are set up:

Now building and running the relevant tests with JDK 25:

The build fails in `pdfsam-i18n` because the gettext `msgcat` tool is missing on this machine (needed to regenerate translation bundles) — an environment gap, unrelated to my change. Let me check if the previously built modules are installed in the local Maven repo, so I can build just the changed modules without `-am`:

The previously built modules are in the local repo. I'll install the updated `pdfsam-ui-components` (deps resolve from the local repo, skipping the broken `pdfsam-i18n` gettext regeneration), then build the four tool modules against it:

`pdfsam-ui-components` compiled and all 8 `FileColumnTest` tests (incl. the 4 new ones) passed. Now the four tool modules:

Tamamdır. Dosya tablosu olan tüm araçlara (Birleştir, Döndür, Karışık Birleştir, Çıkar) "Folder" sütunu eklendi. Böl/Başlangıç sayfası ekleme araçlarında tablo yok (tek dosya alanı kullanıyorlar), onlar etkilenmedi.

Yapılan değişiklikler:
- `FileColumn.java` – `FileColumn.FOLDER` eklendi: dosyanın üst klasörünün tam yolunu gösterir, ada/büyüklüğe benzer şekilde sıralanabilir ve erişilebilirlik metni var (pdfsam-ui-components\...\selection\multiple\FileColumn.java:93)
- Dört aracın seçim bölmesinde `FileColumn.FOLDER`, `FileColumn.NAME`'in hemen ardına eklendi (`MergeSelectionPane.java:50`, `RotateSelectionPane.java:49`, `AlternateMixSelectionPane.java:53`, `ExtractSelectionPane.java:46`)
- `FileColumnTest.java`'ya FOLDER için 4 yeni test eklendi

Doğrulama: `pdfsam-ui-components` (8/8 FileColumnTest) ve 4 araç modülü (19 seçim bölmesi testi) JDK 25 ile derlendi, tümü geçti.

Not: `pdfsam-i18n` derlemesi bu makinede başarısız oluyor çünkü gettext'in `msgcat` aracı kurulu değil (çeviri dosyalarını yeniden üretir); benim değişikliklerimle ilgisi yok, yerel depodaki önceki derlenmiş `pdfsam-i18n` kullanılarak doğrulama yapıldı.