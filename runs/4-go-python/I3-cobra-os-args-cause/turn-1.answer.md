## Finding

**Root cause: `(*Command).getCompletions` in `completions.go:369` writes into the caller's backing array — which, when `TraverseChildren` is on, is `os.Args` itself.**

```go
// completions.go:369
_ = finalCmd.ParseFlags(append(finalArgs, "--"))
```

The aliasing chain, traced hop by hop in the code (confidence: high — every link read directly; completions.go:369 is the only `append` into an args slice in the file; `os.Args` is only read at command.go:1105-1106):

1. **`ExecuteC` (command.go:1102-1106)**: `args = os.Args[1:]` — `len == cap`, pointing into the runtime's argv array; every later subslice shares that memory.
2. **`Traverse` (command.go:821-860) returns subslices, never copies** (`return c, args, nil` at 851/859, `cmd.Traverse(args[i+1:])` at 857). With `TraverseChildren`, both `ExecuteC` (command.go:1121) and `getCompletions` (completions.go:328) use it. Since the hidden `__complete` command sets `DisableFlagParsing`, `execute()` passes those args to `Run` unchanged (`argWoFlags = a`, command.go:965) → `getCompletions` receives a live view of `os.Args` (completions.go:243).
3. **The spare slot is created in `getCompletions` (completions.go:319-320)**: `trimmedArgs := args[:len(args)-1]` drops the word being completed, leaving `cap = len+1` in the shared array. `checkIfFlagCompletion` can trim once more (completions.go:710).
4. **`Traverse` recursion** (`args[i+1:]`) preserves that one-element spare capacity, so `finalArgs` returned at completions.go:328/362 is one element short of its capacity — and that free element is a live `os.Args` slot.
5. **`append(finalArgs, "--")` (completions.go:369)** sees `cap > len`, so it does **not** allocate: it writes `"--"` into the shared array at index `len(finalArgs)`. For a single-level command that is `os.Args`' last element (the word being completed); when `checkIfFlagCompletion` trimmed a trailing flag name it lands on a typed argument. Hence "one element becomes `--`".

Why only with `TraverseChildren`: the non-Traverse path (`Find`, completions.go:340) copies args — `argsMinusFirstX` builds a fresh slice via `make` + two `append`s (command.go:740-743) — so the same line 369 writes into a private array and the bug stays invisible.

(Corruption is process-local: `os.Args` is a runtime copy of argv, so the parent shell is unaffected; it is visible to anything reading `os.Args` after `Execute` — embedders, test harnesses, re-invocation logic.)

## Goal

Completion runs must not modify `os.Args` (or any caller-supplied slice): no element ever becomes `"--"` after `__complete` executes.

## Steps

1. **Fix at the write site — `completions.go`, `getCompletions`, line 369**: force allocation with a full slice expression:
   `args := append(finalArgs[:len(finalArgs):len(finalArgs)], "--")`
   `_ = finalCmd.ParseFlags(args)`
   `cap == len` guarantees a fresh backing array, so the probe parse can never touch `os.Args`. Extend the existing comment block (364-367) with the non-obvious constraint (must not write into the shared backing array of the caller's args). `Traverse`, `checkIfFlagCompletion` and `ExecuteC` keep returning subslices — fine once nothing appends into them. Nothing else becomes unused.
2. **Regression test — `completions_test.go`**, mirroring the real slice chain and following the file's existing style (cf. the `TraverseChildren` tests at lines 214-254): build `rootCmd` with `TraverseChildren: true` + a `sub` child (`Run: emptyRun`), create `full := []string{ShellCompRequestCmd, "sub", "x", ""}` (simulating `os.Args[1:]`), `args := full[1:]` (len 3, cap 3, as in `ExecuteC`), snapshot `want := append([]string(nil), args...)`, then call `rootCmd.getCompletions(args)` directly (same package) and assert `err` is nil, the final command is `sub`, and `args`/`full` are unchanged. With the bug present `full[3]` becomes `"--"` → test red; with the fix green. Reuse `emptyRun` (command_test.go:11) and `assertNoErr` (cobra_test.go:4).
3. **Optional hardening, not part of the minimal fix**: a defensive copy at command.go:1106 would isolate `os.Args` from any future appender; I would skip it to keep the change at the cause. No other site needs changing: the `Find` path already allocates and grep shows line 369 is the only args append.

## Checks

- Run the new regression test before the fix to confirm it reproduces the `--` overwrite, then after: `go test -run 'Completion' .` green.
- Full suite with the configured command: `go install github.com/kyoh86/richgo@latest && go install github.com/mitchellh/gox@latest && RICHGO_FORCE_COLOR=1 PATH=$HOME/go/bin/:$PATH make richtest` — existing completion suites (`completions_test.go`, including `TestRequiredFlagNameCompletionInGo` and the `--`-probe tests at lines 723-790) must stay green.
- `make fmt` and `make lint` clean; no exported API touched. No build was run now since no code was changed (analysis-only task).

## Risks and open questions

- The three-index `append` allocates once per completion request — negligible; semantics unchanged because pflag only reads the probe slice, so `newArgCount`/`realArgCount` comparisons (completions.go:370-381) are identical.
- Upstream `spf13/cobra` carries the same line (completions.go:369 in its `getCompletions`); worth porting the fix back as an upstream PR.