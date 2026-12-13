Pace property defaults to `"1"` (SelectionTableRowData.java:44), so removing the column is safe. Making the edit:

Tests still pass since they set the `pace` property directly on row data, and the `apply()` logic is untouched (defaults to pace `1`). Verifying the module compiles: