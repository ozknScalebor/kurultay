# Real-world problems

3 scenarios: 2 pass, 1 warn, 0 fail · solved (hidden tests): 3/3

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| I3-cobra-os-args-cause – Look into: who changes os.Args? (no change) | ✅ pass | 5 min | plan: planned |
| R12-cobra-os-args – Shell completion corrupts os.Args (Go, slice aliasing) | ✅ pass | 35 min | task: dry-run (2 files) |
| R13-click-parameter-source – get_parameter_source() is None during type conversion (Python) | ⚠️ warn | 19 min | task: dry-run (4 files) |

## I3-cobra-os-args-cause – pass

- ok mode: plan – expected plan
- ok nothing changed: the project was not changed
- ok cause found: the answer names the cause the upstream fix removed

## R12-cobra-os-args – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (2 s)

## R13-click-parameter-source – warn

- **warn** turn 1 · repeated calls: run_command {"command":"python -m pytest tests/test_context.py tests/test_defaults.py tests/test_optio ×2
- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (6 s)
