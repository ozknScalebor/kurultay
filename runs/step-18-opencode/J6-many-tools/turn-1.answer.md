Only 4 tools have file tables (merge, rotate, extract, alternate mix); the others use a single-file pane. I'll add a `FOLDER` column to the shared `FileColumn` and wire it into each table.

Şimdi dört aracın seçim bölmelerine `FileColumn.FOLDER` ekleniyor:

Test ekleniyor `FileColumn` içindi:

Şimdi derleyip testleri çalıştırarak doğrulayayım:

`pdfsam-i18n` modülünde, değişikliklerimden önce de mevcut olan ve içeri aktarılan İbranice `.po` kaynaklı (`Messages_iw.properties`) ilgisiz bir kaynak oluşturma (resource-generation) hatası var. `antrun` yeniden adlandırma adımını atlayarak derleme ve testleri çalıştıracağım:

PowerShell, `-D` bayrağını bölüyor. Onu tırnak içine alıyorum:

`pdfsam-i18n` şimdi derleniyor. Üzerinde çalıştığım modüller için tam derleme ve testler:

The jar failures were stale `target/` leftovers. Running a clean build:

Root cause: Maven itself runs on an older JDK whose `jar` tool can't read the Java-25 `module-info.class` (version 69) — an environment quirk unrelated to the change. I'll verify with `clean test` (no jar packaging needed):

CI workflow uses Liberica JDK (bundles JavaFX); this runner has Temurin without JavaFX, but `env.CI=true` wrongly activates the "javafx provided" profile. Clearing `CI` for a local build:

Compile is fine; one of my new tests is wrong — on Windows `new File("/a/one.pdf")` resolves to a full absolute path that still includes the file name. Fixing the test to compare actual folder values: