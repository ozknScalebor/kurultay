Now I understand the structure. Each tool's file table (merge, alternate-mix, extract, rotate) defines its columns explicitly. I'll add a `FOLDER` value to `FileColumn` and include it in each tool's column list. Let me first check the tests for column assumptions:

Tests build their own column lists, so adding a new enum value is safe. Let me check how i18n translations are stored for existing column titles:

Translations come from `.po` files; untranslated strings fall back to English, so `i18n().tr("Folder")` is enough. Now I'll implement:

Now add `FileColumn.FOLDER` to the four tool selection panes:

Now add tests for the FOLDER column:

Now verify compilation. Let me check the build tooling available:

JDK 25 is available in the toolcache. I'll scope `JAVA_HOME` to the command only and run Maven offline (no downloads) to compile the affected modules and run the column tests:

PowerShell split the `-D` argument. Quoting them:

The gettext dist step didn't regenerate the Hebrew properties file this run, so the antrun rename fails. That rename is irrelevant to this change — I'll skip just that step:

`-Dantrun.skip=true` didn't work. Let me inspect the plugin to find the right skip property:

The property is `maven.antrun.skip`. Retrying:

CI bundles JavaFX inside the JDK (`jdk+fx` Liberica) and the `ci-javafx-provided` profile (activated by `env.CI=true` here) breaks transitive JavaFX resolution on a plain Temurin JDK. I'll unset `CI` just for this command:

No `msgfmt` on this machine (CI installs gettext via scoop/apt), so the translation properties can't be generated and the Hebrew-rename antrun step fails. I'll skip that step — it's unrelated to this change:

Build passed. Let me confirm the test actually ran:

All 8 tests pass. Now run the full test suites of the four affected tool modules to catch regressions:

Full suite exceeded the 15-min command timeout. I'll target just the selection-pane tests that exercise the modified column lists:

Need `-am` for reactor SNAPSHOT deps. Retrying with it and a longer timeout: