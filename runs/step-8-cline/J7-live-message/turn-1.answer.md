I'll find the Extract tool's file table and remove its Size column. Let me search the codebase.

The Extract tool likely uses the shared `SelectionTable`/`MultipleSelectionPane`. Let me find where Extract configures its columns.

Found it. The Extract tool's file table is defined in `ExtractSelectionPane.java`, which passes `LongColumn.SIZE`. Let me read the file to check imports before editing.

The file is clear. `LongColumn` import stays (still needed for `LAST_MODIFIED`); I only remove `LongColumn.SIZE` from the column list.

Now let me verify the change and compile the extract module to confirm it builds.

The edit is in place. Let me compile the extract module to verify it builds correctly.

PowerShell mangled the `-D` flags. Let me quote them properly.

The build needs a JDK 25 toolchain. Let me check what JDKs are available on this machine.

Only JDK 17 is on PATH but the project wants a JDK 25 toolchain. Let me check available JDKs and the pom's toolchain config.

The toolchain requirement comes from a parent pom. Let me check the root pom.

The `toolchain` profile activates on JDK < 25, and the build needs `--release 25` with preview features. This is a GitHub Actions runner — let me check for a hosted JDK 25.

No JDK 25 exists on this machine, so the full Maven build (which needs `--release 25 --enable-preview`) can't run here. Let me do a syntax-level validation with the available JDK 17 javac — distinguishing syntax errors from expected missing-classpath errors.

Only expected classpath errors so far. Let me capture the full javac output to a file to confirm there are no syntax errors.

All errors are missing-classpath errors — zero syntax errors, so the file parses cleanly. Let me double-check whether any other JDK (25) hides elsewhere in the hosted toolcache before concluding the full build can't run.

Only JDK 17 is available — JDK 25 genuinely isn't on this machine, so the full Maven build can't execute here. Let me run a final check for anything else (tests, i18n keys) referencing the Extract table's Size column.

There's a pre-existing uncommitted change in `RotateSelectionPane.java` (not mine) — let me inspect the full diff and the Extract test to make sure nothing asserts the Size column.

Everything checks out. The task is complete.

## Summary

**Change made:** Removed the **Size** column from the Extract tool's file table.

**File edited:** `D:\a\_temp\run-work\pdfsam\pdfsam\pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java` (lines 45–48)

```java
// Before
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);

// After
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, IntColumn.PAGES,
        LongColumn.LAST_MODIFIED);
```

The Extract tool's file table now shows: **Loading indicator, Name, Pages, Last Modified** (Size removed).

**Key decisions & verification:**
- The `LongColumn` import was **kept**, since it's still used for `LongColumn.LAST_MODIFIED`.
- The call matches the varargs constructor `MultipleSelectionPane(String, boolean, boolean, TableColumnProvider<?>...)`, the same pattern used by the other tools' panes.
- `ExtractSelectionPaneTest.java` contains no column assertions, so no test changes were needed, and a codebase search found no other references to the Extract table's Size column.
- **Syntax validation:** compiled the file standalone with javac — the only errors reported are missing-classpath/package errors (expected when compiling without dependencies); there are **no syntax errors**.
- **Full build limitation:** the full `mvn compile` could not be run because the project requires a **JDK 25 toolchain** (`--release 25 --enable-preview`, per the root `pom.xml`), and this machine only has JDK 17 Temurin installed. The change itself is a minimal, pattern-consistent varargs argument removal, so compile risk is negligible.

**Note (pre-existing, unrelated):** the working tree also contains an uncommitted change in `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java` that removes `LongColumn.LAST_MODIFIED` from the **Rotate** tool's table — that was already present before my edit and I did not modify it.