# Real-world problems

3 scenarios: 2 pass, 1 warn, 0 fail · solved (hidden tests): 3/3

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| I3-cobra-os-args-cause – Look into: who changes os.Args? (no change) | ✅ pass | 4 min | plan: planned |
| R12-cobra-os-args – Shell completion corrupts os.Args (Go, slice aliasing) | ✅ pass | 11 min | task: dry-run (2 files) |
| R13-click-parameter-source – get_parameter_source() is None during type conversion (Python) | ⚠️ warn | 10 min | task: dry-run (4 files) |

## I3-cobra-os-args-cause – pass

- ok mode: plan – expected plan
- ok nothing changed: the project was not changed
- ok cause found: the answer names the cause the upstream fix removed

## R12-cobra-os-args – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (2 s)

## R13-click-parameter-source – warn

- **warn** turn 1 · repeated calls: read_file {"end_line":800,"path":"tests/test_context.py","start_line":700} ×2; read_file {"end_line":300,"path":"tests/test_defaults.py","start_line":200} ×2; read_file {"end_line":430,"path":"docs/commands-and-groups.md","start_line":375} ×2; read_file {"end_line":200,"path":"src/click/core.py","start_line":160} ×2
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (5 s)
