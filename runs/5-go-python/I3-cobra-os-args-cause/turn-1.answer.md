## Finding

**Root cause: `completions.go`, `Command.getCompletions`, line 369 — `_ = finalCmd.ParseFlags(append(finalArgs, "--"))`.** That `append` writes the `"--"` probe into spare capacity of a backing array shared with `os.Args`. Confidence: high — every link verified by reading the code.

The aliasing chain during a real completion request (`prog __complete child arg ''`):

1. `ExecuteC` (command.go:1102–1107): no `SetArgs` was called, so `args = os.Args[1:]` — a slice sharing `os.Args`' backing array.
2. With `TraverseChildren` on, `ExecuteC` uses `Traverse` (command.go:1120–1121). `Traverse` (command.go:821–860) never copies: it returns `args[i+1:]` (:857) or `args` (:851/:859), i.e. **subslices of the original array**.
3. The `__complete` command has `DisableFlagParsing: true` (completions.go:237), so `execute` passes its raw args through (`argWoFlags = a`, command.go:964–966) into the `Run` → `getCompletions(args)` (completions.go:243).
4. `getCompletions` splits off the last word (completions.go:319–320) and calls `c.Root().Traverse(trimmedArgs)` (completions.go:327–328), so `finalArgs` is a subslice of `os.Args` with `cap = len + 1` — the spare slot is the last (empty) word typed by the user.
5. Line 369 appends `"--"` for its interspersed/`--` detection probe. Because `len(finalArgs) < cap(finalArgs)`, Go's append stores `"--"` in that spare slot — i.e., **the element of `os.Args` becomes `"--"`**. Everything reading `os.Args` later in the process (init hooks, `ValidArgsFunction`, anything using the caller's slice) sees the mutated value.

Why only with `TraverseChildren`: the `Find` path strips the command word via `argsMinusFirstX`, which allocates a fresh slice with `cap == len` (command.go:740–743), so the append reallocates harmlessly. `Traverse` never copies, so the alias survives on every completion request. (pflag's `Parse` builds its own `f.args` and never writes into the caller's slice; the second parse at completions.go:373 uses `finalArgs` without appending — the probe at :369 is the only writer in the codebase, per grep for `append(finalArgs` / `os.Args`.)

## Goal

Completion must not mutate the caller's argument array: `os.Args` (and any slice passed to `Execute`) stays byte-for-byte identical after a `__complete` run.

## Steps

1. **Fix the single write site** — `completions.go`, `getCompletions`, line 369: pin the capacity so `append` cannot reuse shared memory:
   ```go
   _ = finalCmd.ParseFlags(append(finalArgs[:len(finalArgs):len(finalArgs)], "--"))
   ```
   The full-slice expression forces `cap == len`, so append allocates a fresh backing array; the contents passed to `ParseFlags` are unchanged, so the interspersed/`--` counting behavior (:370, :377–381) is untouched. (Equivalent: copy into a fresh `[]string` of `len+1`.) Do **not** "fix" `Traverse`/`Find` by copying — returning subslices is normal API semantics relied upon elsewhere; the mutation site is where the behavior comes from.
2. **Add a regression test** — `completions_test.go`, exercising the real lineage through the existing harness (`executeCommand` calls `SetArgs`, which keeps the caller's slice):
   ```go
   args := []string{"prog", ShellCompRequestCmd, "child", "arg", ""}
   root := &Command{Use: "prog", TraverseChildren: true, Run: emptyRun, ValidArgsFunction: NoFileCompletions}
   child := &Command{Use: "child", Run: emptyRun, ValidArgsFunction: NoFileCompletions}
   root.AddCommand(child)
   _, err := executeCommand(root, args[1:]...)
   assertNoErr(t, err)
   if args[len(args)-1] != "" { t.Fatalf("completion modified caller's args: %v", args) }
   ```
   Fails today (last element reads `"--"`), passes with step 1.

## Checks

- New test above fails before / passes after the fix (reading chosen: "one element becomes `--`" = the element immediately after `finalArgs`, i.e. the trailing empty `toComplete` word, is overwritten with `"--"`).
- Full suite: `make richtest` (configured verification; `go test ./...` equivalently), plus `make fmt`. Nothing else in the suite should change — the probe's parsed result is identical.

## Risks and open questions

- None functional: the fix only forces a fresh allocation for the throwaway probe slice; completion output/directives are unchanged. A defensive copy inside `Traverse` would be a broader alternative but allocates on every `TraverseChildren` execution — recommended against as the primary change.