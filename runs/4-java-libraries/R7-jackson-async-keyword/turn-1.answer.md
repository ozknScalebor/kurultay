**Report — async parser keyword termination fix (T1)**

## What I found

The async parser's keyword handling lives in `src/main/java/tools/jackson/core/json/async/NonBlockingUtf8JsonParserBase.java`. A keyword token (`true`/`false`/`null`, and non-standard `NaN`/`Infinity`) is ended only when the next byte satisfies `ch < INT_0 || (ch | 0x20) == INT_RCURLY` (i.e. `< '0'`, or `]`/`}` via the `| 0x20` fold). The blocking parsers have the identical condition in `ReaderBasedJsonParser._matchToken/_m