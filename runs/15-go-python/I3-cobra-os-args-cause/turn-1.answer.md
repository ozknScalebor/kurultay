## Finding

The root cause is **`completions.go:369`, in `(*Command).getCompletions`:**

```go
_ = finalCmd.ParseFlags(append(finalArgs, "--"))
```

This is a probe that parses `finalArgs` plus a trailing `"--"` to detect whether `--` was already used (or interspersed parsing is off), by comparing `NArg()` before/after (lines 364–381). The `append` reuses `finalArgs`' backing array when it has spare capacity — and with `TraverseChildren` on, that backing array **is `os.Args`'**. Full chain, all verified in this repo:

1. `command.go:1105-1106` — `ExecuteC` takes `args = os.Args[1:]` with no copy.
2. `command.go:1120-1121` — `TraverseChildren` → `cmd, flags, err = c.Traverse(args)`.
3. `command.go:821-860` — `Traverse` never copies args: it returns `args` verbatim (line 851, 859) or recurses with `args[i+1:]` (line 857). The returned `flags` still alias `os.Args`.
4. The hidden `__complete` command sets `DisableFlagParsing: true` (completions.go:237), so `execute()` passes the slice through untouched (`argWoFlags = a`, command.go:963-966) — the `Run` callback's `args` (completions.go:242) is still the `os.Args` alias.
5. `getCompletions` drops the word being completed by slicing only (`toComplete = args[len(args)-1]`, `trimmedArgs = args[:len(args)-1]`, completions.go:319-320), then calls `Root().Traverse(trimmedArgs)` (line 328). The resulting `finalArgs` is a subslice of the same array whose spare capacity is exactly the dropped element: it sits at index `len(finalArgs)` of the backing array.
6. `append(finalArgs, "--")` sees `len < cap`, writes in place → the last element of `os.Args` is overwritten with `"--"`.

Concrete example: argv `[myprog __complete foo ba]` → after the completion request `os.Args` is `[myprog __complete foo --]`. The element that "becomes `--`" is precisely the word being completed, because that slot is where the probe lands.

**Why it only shows with `TraverseChildren`:** without it, `getCompletions` goes through `Find` (completions.go:340). A matched subcommand gets its args rebuilt into a *fresh* array by `argsMinusFirstX` (`make` + append, command.go:740-743), and unmatched args make `legacyArgs` (command.go:776) return an error that bails out at completions.go:342-345 — before line 369 ever runs. `Traverse` neither copies nor errors, so the aliased slice always reaches the append. (Residual caveat: the Find path can hit the same write if a root command sets a non-nil `Args`, which skips the `legacyArgs` bail — fixing at the append covers both paths.)

Confidence: high — every slice on the path was read; line 369 is the only `append` into a caller-owned slice in the completion flow (`checkIfFlagCompletion` only slices; pflag's `ParseFlags` doesn't mutate its input).

## Goal

A `__complete` run must leave `os.Args` byte-for-byte unchanged, with `TraverseChildren` on.

## Steps

1. **`completions.go`, `getCompletions`, line 369** — make the probe's `append` unable to reuse the shared backing array, using a full slice expression (`cap == len` forces reallocation):
   ```go
   _ = finalCmd.ParseFlags(append(finalArgs[:len(finalArgs):len(finalArgs)], "--"))
   ```
   The `"--"` sentinel then lands in a private copy; the `newArgCount`/`realArgCount` comparison (lines 370, 377-381) is behaviorally identical. This is the place that brings in the behavior (the only write into caller-owned args), so nothing else needs changing and nothing becomes unused. (An equivalent alternative is copying `finalArgs` into a new slice of `len+1`; the one-liner is the idiomatic minimal fix.)

## Checks

- **Regression test** (`completions_test.go`), pinned to the exact element: build a root with `TraverseChildren = true` and a subcommand, set `os.Args = []string{"prog", "__complete", "sub", "ba"}` (fresh backing array), `root.SetArgs(os.Args[1:])`, run `root.Execute()`; assert `os.Args[3] == "ba"` after the call — fails on current code, passes with the fix. Add a mirror test without `TraverseChildren` to pin both code paths.
- Run the configured verification: `go install github.com/kyoh86/richgo@latest && go install github.com/mitchellh/gox@latest && RICHGO_FORCE_COLOR=1 PATH=$HOME/go/bin/:$PATH make richtest`, plus `make fmt`. Note: I could not execute commands in this planning session; the implementer must run these.

## Risks and open questions

- One small allocation per completion request (only on the probe call) — negligible.
- Existing tests didn't catch this because they pass `SetArgs` slices that don't alias `os.Args`; the new test must alias a real `os.Args` value as described.