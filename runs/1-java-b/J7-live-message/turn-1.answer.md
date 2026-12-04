Removed both the Size and Last modified columns from the Extract tool's file table, per the revised request.

Change:
- pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java — the pane now passes only `new LoadingColumn(ownerModule), FileColumn.NAME, IntColumn.PAGES` to the parent constructor (previously also `LongColumn.SIZE` and `LongColumn.LAST_MODIFIED`); the unused `LongColumn` import was removed. Extract's table is now: index "#", Loading, Name, Pages