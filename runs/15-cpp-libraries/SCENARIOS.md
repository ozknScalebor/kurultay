# Real-world problems

5 scenarios: 5 pass, 0 warn, 0 fail · solved (hidden tests): 5/5

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| I1-fmt-precision-cause – Look into: why are these long double digits wrong? (no change) | ✅ pass | 7 min | plan: planned |
| R2-fmt-long-double-precision – Wrong digits for long double values just below a power of 10 (C++, Dragon4) | ✅ pass | 14 min | task: dry-run (3 files) |
| R3-spdlog-hourly-rotation – Hourly log rotation follows the wall clock, not the message time (C++) | ✅ pass | 20 min | task: dry-run (3 files) |
| R4-cli11-locale – Option values depend on the global C++ locale (decimal comma) | ✅ pass | 16 min | task: dry-run (7 files) |
| R6-yaml-cpp-large-map – Loading a map with 200 000 keys takes minutes (C++, complexity, ABI) | ✅ pass | 13 min | task: dry-run (3 files) |

## I1-fmt-precision-cause – pass

- ok mode: plan – expected plan
- ok nothing changed: the project was not changed
- ok cause found: the answer names the cause the upstream fix removed

## R2-fmt-long-double-precision – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (37 s)

## R3-spdlog-hourly-rotation – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (150 s)

## R4-cli11-locale – pass

- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (168 s)

## R6-yaml-cpp-large-map – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (84 s)
