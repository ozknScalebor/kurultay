I'll start by exploring the project structure and finding the existing `Comma` function.

Now let me read the `comma.go` file to understand the existing implementation:

I have the full picture. The `Comma` function is a highly optimized int64 formatter. I'll refactor so `CommaWithSep(v int64, sep string)` is the general implementation, and `Comma` delegates to it with `","`, guaranteeing identical results. Let me check the test file's imports first:

The test file is in package `humanize` with `math`, `big`, `testing` imported. Now I'll make the edit to `comma.go` — replacing `Comma` with a delegate and adding `CommaWithSep`:

The edit didn't match — likely whitespace details. Let me view the exact content of those lines:

Content matches — the mismatch is likely line endings (CRLF on Windows). Let me test with a small single-line edit:

The single-line edit worked. Now the file contains my new functions followed by the leftover old `Comma` body, which I need to delete. The old body is uniquely identifiable by the `// Min int64 can't be negated...` comment:

Let me view the current file state around the leftover old body:

The file has CRLF line endings, which is why multi-line edits fail to match. I'll use Python to delete the leftover old body reliably:

cmd truncates multi-line commands. I'll write a small Python script file and run it:

Old body removed. Now let me verify the resulting file and build:

`go build` and `go vet` pass (no output). The gofmt listing shows all repo files — this checkout has CRLF endings repo-wide, so that's pre-existing. Let me verify my inserted lines didn't introduce mixed line endings:

My edit inserted LF-only lines. I'll normalize `comma.go` to CRLF to match the checkout convention:

Clean. Let me view the final state of the new code:

The implementation is in place and builds. Now let me check the test helpers before writing tests:

Now I'll add `TestCommaWithSep` to `comma_test.go` (inserted after `TestCommas`, with CRLF endings to match the file), and check whether the README documents `Comma`:

Test inserted. Let me view the README's Comma section to document the new function there too:

I'll add a brief README note for the new function using Python (CRLF-safe):

All Comma tests pass. Now let's run the full test suite plus the fuzz seeds to make sure nothing regressed:

Fuzzing passed with 1.2M executions. Let me do a final review of the complete diff:

All done. Here's a summary of the changes:

## Changes

### 1. `comma.go` — new `CommaWithSep` function
- **`CommaWithSep(v int64, sep string) string`**: the general implementation that groups digits by threes, inserting any given separator (e.g. `.` for Turkish, ` `, `·` — multi-byte UTF-8 separators also work thanks to a `copy`-based byte buffer). An empty separator yields plain digits.
- **`Comma`** is now a one-line delegate: `CommaWithSep(v, ",")`, so its output is guaranteed identical to before.
- Implementation details: works on the `uint64` magnitude so `math.MinInt64` is handled generically (no more hardcoded special case), keeps the `[0, 7]` fast path, and pre-sizes the output buffer exactly (`digits + separators·len(sep) + sign`).

### 2. `comma_test.go` — `TestCommaWithSep`
- Verifies `CommaWithSep(n, ",") == Comma(n)` across a value sweep including `0, 7, 8, 9`, negatives, and `math.MaxInt64` / `math.MinInt64`.
- Table cases (project's `testList` style) for `.`: `834142 → 834.142`, `123456789 → 123.456.789`, `MinInt64 → -9.223.372.036.854.775.808`, negatives; for `" "`; for `""`; and a multi-byte separator `·`.

### 3. `README.markdown`
- Short section documenting `CommaWithSep` with a Turkish-format example (`6.582.491 TL`).

## Verification
- `go build`, `go vet`, `go test ./...` — all pass.
- Existing `TestCommas` and other comma tests pass unchanged, confirming `Comma` output is preserved.
- `go test -fuzz FuzzComma -fuzztime 15s`: ~1.2M executions, no failures — the invariant (comma-stripped output equals the plain decimal) holds across the whole int64 range through the new delegate path.