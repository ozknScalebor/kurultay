The `LongColumn` import is still needed for `LAST_MODIFIED`, restoring it:

The build fails in an unrelated pre-existing i18n module issue (Hebrew properties rename). Resuming the build after that module:

The i18n module failure is a pre-existing environment issue (gettext `Messages_iw.properties` generation, unrelated to my change). Let me verify compilation of the extract module against existing build artifacts:

`Messages_he.properties` already exists, so the antrun step is redundant here. Trying to skip it to unblock the compile:

The CI profile expects a JavaFX-bundled JDK; this env has Temurin 17 without it. Overriding `CI` so Maven resolves JavaFX jars from the local repo:

Compilation succeeded. Now running the extract module tests:

5 failures are Monocle headless environment issues, unrelated to the change. Retrying without headless flags (CI Windows runs tests with a real display):

Done. Removed the Size column from the Extract tool's file table in `pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java:45-46` (dropped `LongColumn.SIZE`; kept `LongColumn` import for `LAST_MODIFIED`). Module compiles and all 10 extract tests pass, including `ExtractSelectionPaneTest`.

Note: full build initially failed due to pre-existing environment issues only (gettext `Messages_iw.properties` and the `CI=true` profile expecting a JavaFX-bundled JDK) — worked around them locally without touching tracked files.