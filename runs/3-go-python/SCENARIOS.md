# Real-world problems

3 scenarios: 2 pass, 0 warn, 1 fail · solved (hidden tests): 2/3

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| I3-cobra-os-args-cause – Look into: who changes os.Args? (no change) | ✅ pass | 4 min | plan: planned |
| R12-cobra-os-args – Shell completion corrupts os.Args (Go, slice aliasing) | ✅ pass | 22 min | task: dry-run (2 files) |
| R13-click-parameter-source – get_parameter_source() is None during type conversion (Python) | ❌ fail | 34 min | task: dry-run (3 files) |

## I3-cobra-os-args-cause – pass

- ok mode: plan – expected plan
- ok nothing changed: the project was not changed
- ok cause found: the answer names the cause the upstream fix removed

## R12-cobra-os-args – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (2 s)

## R13-click-parameter-source – fail

- **warn** turn 1 · step limit: 3 agent(s) hit the step limit – with a report
- **warn** turn 1 · todo list: none of 4 items done at the end
- **fail** hidden tests: the agent's change does not apply to a clean checkout: error: patch failed: src/click/core.py:3540 error: src/click/core.py: patch does not apply
- ok after the budget note: 1 read/search call(s) after "9 steps left"
- ok mode: task – expected task
