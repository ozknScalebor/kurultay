I'll start by exploring the codebase to find the Alternate mix tool's file table and the "Pace" column.

The Alternate mix tool lives in `pdfsam-tools/pdfsam-alternate-mix`. Let me read the selection pane that contains the file table:

Now let me look at the supporting classes — `PaceColumn`, `SelectionTableRowData` — and the test file to understand the impact:

Let me read the `SelectionTableRowData` and `PaceColumn` classes to understand how `pace` behaves:

Now let me check all usages of `PaceColumn` and the