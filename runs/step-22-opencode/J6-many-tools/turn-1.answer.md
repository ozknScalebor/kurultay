Now let me check the i18n resources and tests for the columns:

Now let me look at the existing tests for the selection table and check the build setup:

Maven and Java 17 are available. Let me check if any tests assert on column sets, and check the parent pom for the required Java version:

JDK 25 is available for the build. Now let me implement the `FOLDER` column in `FileColumn`:

Now add the needed static import:

Now add the column to all four tools' selection tables:

Now add tests for the new column:

Let me verify the edited files:

Now build the affected modules with JDK 25:

The i18n module build failed. Let me inspect its pom:

The i18n build needs `msgfmt` (gettext), which CI installs via scoop on Windows. Let me install it via choco:

choco doesn't have gettext. I'll download the gettext binaries directly (same as CI does via scoop) to a temp dir:

GitHub downloads are blocked by the proxy. Let me check if the local Maven repo already has the snapshot artifacts, and try skipping just the antrun rename step:

The generated bundles are empty (msgfmt missing), but tests fall back to msgid so `Locale.UK` tests still work. Let me check whether other modules rely on antrun before skipping it:

Only the i18n rename uses antrun in the modules we build. Running the build with that step skipped:

PowerShell needs the `-D` arg quoted:

The skip flag didn't take effect. Let me check the plugin's actual skip parameter:

The property is `maven.antrun.skip`:

JavaFX is missing (CI uses a Liberica JDK+FX bundle). Let me check how the build handles JavaFX:

The `CI=true` env activates a profile that makes JavaFX `provided` (CI's JDK bundles FX, ours doesn't). Disable that profile locally:

Build passes. Now run the new column tests:

My test assertion was wrong (different file names in the same folder aren't equal). Fixing the test:

All 8 tests pass. Now run the full `pdfsam-ui-components` test suite to verify nothing else broke:

All 191 tests pass. Now run the four tool modules' tests too:

All tests pass. Final diff review:

Tamamlandı. Yapılan değişiklikler:

- **`FileColumn.java`** (pdfsam-ui-components): Yeni `FOLDER` kolonu eklendi — dosyanın bulunduğu klasörün tam yolunu gösterir, klasör yoluna göre sıralanır ve erişilebilirlik metni içerir (FileColumn.java:94).
- **4 aracın dosya tablosu** ("Name" kolonunun hemen yanına):
  - Merge → `MergeSelectionPane.java:49`
  - Rotate → `RotateSelectionPane.java:49`
  - Extract/Split → `ExtractSelectionPane.java:46`
  - Alternate Mix → `AlternateMixSelectionPane.java:53`
- **`FileColumnTest.java`**: FOLDER için 4 yeni test eklendi.

Doğrulama: `pdfsam-ui-components` (191 test) ve 4 araç modülünün tümü derlendi, testlerin tamamı geçti.

Not: "Folder" başlığı `i18n().tr("Folder")` ile eklendi; çeviriler (po dosyaları) standart akışta çevirmenler tarafından tamamlanır, şimdilik İngilizce gösterilir. Ayrıca bu makinede `msgfmt` (gettext) bulunmadığından pdfsam-i18n'deki İbranice dosya adlandırma adımını `-Dmaven.antrun.skip=true` ile atladım (yalnızca derleme doğrulaması için, depoda değişiklik yok).