Now let me check the tool tests to see if they assert column structure, and look at SelectionTableRowData:

Now I have the full picture. Let me check all places where selection table columns are defined:

Now the four tool selection panes:

The install plugin is missing from the local repo. Let me try `test` instead, which may use already-cached plugins:

The project needs JDK 25 with preview features; JDK 25 is installed but the toolchains file only lists 17. I'll pass an alternative toolchains file via a command-line parameter (a temp helper file, deleted afterwards — no settings changed):

The failure is a pre-existing build quirk in `pdfsam-i18n` (an antrun step expects `Messages_iw.properties`). Let me check how the gettext plugin names the Hebrew bundle on the different installed JDKs:

The previous build ran Maven on JDK 11, where the Hebrew locale is named `iw` (matching the antrun step). I'll run Maven with JDK 11 as its JVM (the toolchain still selects JDK 25 for compilation):

The plugin hardcodes `he`→`iw`. Let me run the i18n module build verbosely to see what `dist` actually does:

`msgcat` (GNU gettext) is not installed on this machine — that's why the Hebrew bundle can't be regenerated, and the build's antrun step then fails. This is a pre-existing environment gap, unrelated to my change. I'll work around it within `target/` build output only (restoring the state a successful build would produce), then build the modules I touched:

`CI=true` activates a profile that puts JavaFX in `provided` scope. I'll deactivate it for this build invocation only:

The move consumed the temp file; I'll recreate it before each build:

Build takes longer than 15 minutes. Let me split it: first compile without tests, then run tests for the changed modules with a longer timeout:

Compilation passed. Now run the relevant tests (new FileColumn tests plus the selection-table/pane tests affected by the column change):