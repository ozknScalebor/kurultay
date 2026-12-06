# Real-world problems

2 scenarios: 2 pass, 0 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R12-cobra-os-args – Shell completion corrupts os.Args (Go, slice aliasing) | ✅ pass | 0 min | – |
| R13-click-parameter-source – get_parameter_source() is None during type conversion (Python) | ✅ pass | 0 min | – |

## R12-cobra-os-args – pass

- ok base fails: the tests fail without a change (exit 1)
- ok fix passes: the upstream fix passes (2 s)

## R13-click-parameter-source – pass

- ok base fails: the tests fail without a change (exit 1)
- ok fix passes: the upstream fix passes (4 s)
