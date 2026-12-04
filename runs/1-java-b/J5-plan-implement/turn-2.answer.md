Removed the "Last modified" column from the Rotate tool's file table.

**Changes**
- `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java`: dropped the `LongColumn.LAST_MODIFIED` argument from the `super(...)` call. The pane now passes Loading + Name + Size + Pages + Page ranges; `LongColumn` is still imported for `SIZE`. `LongColumn.LAST_MODIFIED` itself is untouched (still used by merge/extract/alternate-mix panes and ui-components tests).
- `pdfsam-tools/