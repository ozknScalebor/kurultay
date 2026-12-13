Now let me check the tests for these panes to see if any assert on columns:

I have the full picture. Now let me set up the task list and implement:

Now let me look at the pane tests to add Folder column assertions:

Now add the tests. First FileColumnTest:

Now add Folder column presence tests to the four pane tests:

Now build the affected modules. First compile everything needed, then run their tests:

The failure is in `pdfsam-i18n` (unrelated to my change – an antrun rename step). Let me inspect it:

The gettext plugin only generated `Messages_en.properties`, so the pre-existing antrun step that renames the Hebrew bundle fails. Let me check other antrun usages, then work around it:

Root pom only manages the version — safe to skip antrun for this build:

PowerShell splitting issue — quote the -D args:

Pre-existing env issue again — compiled bytecode is Java 25 (major 69) but Maven runs on JDK 17. Let me check what JDK the project expects:

Project targets Java 25 via a toolchain, but Maven runs on JDK 17. I'll run Maven itself with JDK 25:

JavaFX platform classifier missing. Let me check how the pom handles it:

CI uses a `jdk+fx` (JavaFX-bundled) JDK. Let me check what's available locally and how themes resolves JavaFX:

pdfsam-model, which also requires javafx modules, compiled fine — so something is off specifically in themes' module path. Let me debug with `-X`:

javafx-base isn't on themes' module path at all. Let me check the root pom profiles:

Found it: the `ci-javafx-provided` profile (root pom:163) activates on `CI=true` (this is a GH Actions runner) and makes JavaFX `provided`, expecting a JavaFX-bundled JDK. The Temurin JDK here has no JavaFX modules, so I'll unset `CI` to use the normal compile-scope JavaFX resolution:

Build passed. Now run the tests of the affected modules:

UI test failures are broad (unrelated tests too). Let me check the actual error:

All failures are `monocle headless platform not found` — an environment issue (TestFX Monocle jar missing), not related to my change. Let me check the profile that adds it:

Both CI profiles trigger on `env.CI=true` — I need monocle (first) but not provided-scope JavaFX (second). Deactivate the latter explicitly:

All 5 modules pass — BUILD SUCCESS. Final review of the changes:

Tamamlandı. Pdfsam'daki tüm dosya tablolarına (Merge, Rotate, Alternate Mix, Extract araçları) yeni bir **Folder** sütunu eklendi:

**Yapılan değişiklikler:**
- `FileColumn.java` (pdfsam-ui-components) – Dosyanın bulunduğu klasörü gösteren yeni `FOLDER` girdisi eklendi: tam yol görüntüleme, tooltip, erişilebilirlik metni ve alfabetik sıralama desteğiyle (pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\FileColumn.java:92).
- `MergeSelectionPane`, `RotateSelectionPane`, `AlternateMixSelectionPane`, `ExtractSelectionPane` – Sütun listelerine `FileColumn.FOLDER` eklendi (Name sütununun hemen ardından). Bu dört araç, uygulamadaki çoklu dosya tablosuna sahip tüm araçlardır; kalan araçlar tek dosya seçimi kullandığından tabloları yok.
- Testler – `FileColumnTest`'e 4 yeni test; her aracın pane testine Folder sütununun varlığını doğrulayan test eklendi.

**Doğrulama:** Etkilenen 5 modül derlendi ve tüm testler geçti (BUILD SUCCESS; örn. ui-components 191 test, FileColumnTest 8/8).

Not: Bu ortamda derleme yaparken `pdfsam-i18n`'deki önceden var olan iki ortam sorununu geçici olarak aştım (gettext paketi eksik → `-Dmaven.antrun.skip=true`; Maven JDK 17'de çalışıyordu → JAVA_HOME JDK 25'e alındı). Kaynak kodda hiçbir yapılandırma değişikliği yapmadım.