## Report (T1 – async keyword followed by `[`/`{`)

**Status: change ~80% done, but NOT complete and NOT verified — the build currently does not compile** because the new status constants I reference are not yet defined. Details below.

### Root cause (confirmed by reading + a repro run)

- Blocking parsers end a keyword only if the following byte is *not* a Java identifier part: `ReaderBasedJsonParser._matchTrue/_matchFalse/_matchNull` (`src/main/java/tools/jackson/core/json/ReaderBasedJsonPars