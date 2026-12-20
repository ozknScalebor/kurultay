Now let me look at the other three selection panes:

All tools' file tables go through `MultipleSelectionPane`/`SelectionTable` with `FileColumn`. Let me check all usages of `FileColumn` to be sure I cover every table:

Now let me verify the remaining tools (simple-split, split-by-bookmarks, split-by-size, backpages) don't have file tables:

Confirmed: only merge, rotate, alternate-mix and extract have multi-file tables; the rest use single-file panes. Now I'll add the FOLDER column:

Now add the column to all four tool selection panes:

Now add tests for the new column:

Now let me check the build tooling available:

JDK 25 is available at `/usr/lib/jvm/temurin-25-jdk-amd64` (project targets release 25). Let me compile the affected modules:

The i18n module needs GNU gettext (`msgcat`), which isn't installed. Let me check if the modules were previously installed in the local repo so I can compile against them:

The gettext dist step tolerates the missing `msgcat` (logs errors), but antrun's Hebrew rename fails. Let me check if antrun has a skip property:

The antrun `skip` has no user property, so I can't skip it via CLI. The workaround: pre-create the expected Hebrew properties file in the build output dir (target/) so the rename step succeeds — confined to build output, no project/computer changes:

The reactor order shows `themes` fails before `ui-components` even builds. The pre-existing `target/classes` (model, core, ui-components) came from an earlier build without `CI=true`, so the `ci-javafx-provided` profile (provided scope breaks JPMS transitive resolution here) wasn't active then. Let me verify by compiling with CI deactivated (env only, for this command):

I forgot to actually unset CI. Let me redo it properly:

Confirmed: with `CI` unset, the build works. Now compile all affected modules:

All modules compile. Now let me check the test setup (surefire config, xvfb availability) to run tests headlessly:

xvfb is available. Let me check GTK libs and then run the ui-components tests under a virtual display (mirroring the CI setup, minus the CI-only profiles that break compile on this machine):

I need `-am` for the reactor. Let me check if the tools have relevant tests too:

Pane tests don't assert columns, good. Now run the relevant tests (ui-components + the 4 tools) in one reactor run:

The collator ignores path punctuation, so "other" sorts after "folder". My test expectation was wrong, not the comparator. Fixing the test:

The comparator receives the folder `File` (the column item), but I passed the original files. Fixing the test to compare folders:

All targeted tests pass. Now run the full ui-components suite (plus upstream modules) to catch any regressions:

All upstream + ui-components tests pass. Now the full test suites of the four affected tools:

All tests pass. Let me clean up helper files and review the final diff:

Tamamdır. Tüm araçların dosya tablolarına, dosyanın bulunduğu klasörü gösteren yeni bir **Folder** sütunu eklendi:

- `FileColumn.java:92` – yeni `FOLDER` sabiti: başlık "Folder", hücrede dosyanın üst klasörünün tam yolu, erişilebilirlik metni `Folder: {0}` (i18n ile çevrilebilir), Collator'a dayalı sıralama
- Dört aracın seçim panesine `FileColumn.NAME`'in hemen ardına eklendi: `MergeSelectionPane.java:50`, `RotateSelectionPane.java:49`, `AlternateMixSelectionPane.java:53`, `ExtractSelectionPane.java:46` (tablolu araçlar yalnızca bu dördü; split/backpages araçları tek dosya seçimi kullanıyor, tabloları yok)
- `FileColumnTest.java` – yeni sütun için 4 test eklendi

**Doğrulama:** ui-components (191 test) ve merge/rotate/alternate-mix/extract araçlarının tüm testleri geçti.

**Bu bilgisayardaki eksikler:**
- `pdfsam-i18n` modülünün derlemesi GNU gettext'in `msgcat` aracını istiyor; kurulu değil (kurulum iznim yok). Bu yüzden çeviri .po dosyaları işlenemiyor; derlemeyi o adımı atlatarak yaptım (yalnızca build çıktısı klasörüne geçici dosya koyup sildim).
- Ortam değişkeni `CI=true` iken `ci-javafx-provided` profili JavaFX bağımlılıklarını provided yapıp `module not found: javafx.base` hatası veriyor; derleme/testleri `CI` değişkeni kapalı olarak çalıştırdım (yalnızca komut ortamı, kalıcı değişiklik yok).