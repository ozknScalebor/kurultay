## Finding

**Root cause: `completions.go:369`, inside `func (c *Command) getCompletions` (completions.go:316):**

```go
_ = finalCmd.ParseFlags(append(finalArgs, "--"))
```

This line is a *probe* (comment at lines 364-367): it parses `finalArgs` plus a sentinel `"--"` and compares `Flags().NArg()` (line 370) against a clean re-parse (lines 373/377) to detect an already-present `--` or `interspersed=false`. The intent is read-only, but `append(finalArgs, "--")` on a slice whose `len < cap` does **not** allocate — it writes the string `"--"` into the caller's backing array. That backing array is `os.Args`.

**Aliasing chain (all verified in this repo):**
1. `ExecuteC` (command.go:1102-1107) takes `args = os.Args[1:]` as-is, no copy.
2. With `TraverseChildren`, both `ExecuteC` (command.go:1120-1121) and `getCompletions` (completions.go:327-328) use `Traverse` (command.go:821), which only **re-slices** its input (`args`, `args[i+1:]` — command.go:851, 855, 857, 859); it never copies.
3. The hidden `__complete` command has `DisableFlagParsing: true` (completions.go:237), so `execute` sets `argWoFlags = a` (command.go:964-965) and passes the same re-slice to `Run` (command.go:1019) → `getCompletions` (completions.go:243). `toComplete := args[len(args)-1]` / `trimmedArgs := args[:len(args)-1]` (lines 319-320) re-slice again — still the `os.Args` array.
4. Line 369's `append` then clobbers the element right after `finalArgs` in that array — usually the word being completed (`toComplete`, typically the trailing empty string), and for flag-value completion — where `checkIfFlagCompletion` (line 362) trims the flag name from `finalArgs` — it can be a typed element (e.g. `prog __complete sub --flag ""` turns `os.Args` into `[prog __complete sub -- ""]`).

**Why only with `TraverseChildren`:** the alternative branch (completions.go:340) uses `Find` → `argsMinusFirstX` (command.go:715), which allocates a fresh slice with `make([]string, 0, len(args)-1)` and copies (command.go:740-743), so there `finalArgs` owns its backing array and the `append` cannot reach `os.Args`. `Traverse` has no such copy.

Line 369 is the only such mutator in the completion path: all other `append`s in `completions.go` build new slices from empty literals (`directives`, `completions`), and `stripFlags`/`argsMinusFirstX`/`Traverse` never write into their input.

## Goal

Completion must not mutate the process argument vector: the sentinel `"--"` probe must never write into the caller's backing array.

## Steps

1. **`completions.go`, `getCompletions`, line 369** — make the probe slice non-aliasing with three-index slicing:
   ```go
   _ = finalCmd.ParseFlags(append(finalArgs[:len(finalArgs):len(finalArgs)], "--"))
   ```
   Capping the slice at its length forces `append` to allocate a fresh array. Works with the module's `go 1.15` floor (go.mod:3), unlike `slices.Clip` (Go ≥ 1.21). The probe logic (`newArgCount`/`realArgCount`, lines 368-381) stays unchanged.
2. **`completions_test.go`** — add a regression test mirroring the real `os.Args` path (`SetArgs` stores the exact slice; every level re-slices it, like `ExecuteC` does with `os.Args[1:]`): root with `TraverseChildren: true`, one subcommand, `args := []string{ShellCompRequestCmd, "sub", "arg1", ""}`, `SetArgs(args)`, `ExecuteC()`, assert `args[2] == "arg1"` afterwards; plus a flag-value variant (`ShellCompRequestCmd, "sub", "--flag", ""`) since there the clobbered slot lands on a typed element.
3. Nothing becomes unused; no imports or docs change.

## Checks

- `go test ./... -run 'Completion|Traverse'`, then the configured `RICHGO_FORCE_COLOR=1 PATH=$HOME/go/bin:$PATH make richtest` after installing richgo/gox.
- The regression test must fail on the current line 369 and pass after the fix.
- `doc` module untouched.

## Risks and open questions

None of substance: one tiny allocation per completion request (previously sometimes free via aliasing), negligible against correctness.