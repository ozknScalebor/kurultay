# Real-world problems

5 scenarios: 3 pass, 1 warn, 1 fail · solved (hidden tests): 4/5

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| I1-fmt-precision-cause – Look into: why are these long double digits wrong? (no change) | ✅ pass | 21 min | plan: planned |
| R2-fmt-long-double-precision – Wrong digits for long double values just below a power of 10 (C++, Dragon4) | ✅ pass | 37 min | task: dry-run (2 files) |
| R3-spdlog-hourly-rotation – Hourly log rotation follows the wall clock, not the message time (C++) | ⚠️ warn | 44 min | task: dry-run (3 files) |
| R4-cli11-locale – Option values depend on the global C++ locale (decimal comma) | ✅ pass | 36 min | task: dry-run (6 files) |
| R6-yaml-cpp-large-map – Loading a map with 200 000 keys takes minutes (C++, complexity, ABI) | ❌ fail | 54 min | task: – |

## I1-fmt-precision-cause – pass

- ok mode: plan – expected plan
- ok nothing changed: the project was not changed
- ok cause found: the answer names the cause the upstream fix removed

## R2-fmt-long-double-precision – pass

- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (34 s)

## R3-spdlog-hourly-rotation – warn

- **warn** turn 1 · repeated calls: run_command {"command":"mkdir -p build && cd build && cmake .. -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_ ×2
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (148 s)

## R4-cli11-locale – pass

- ok after the budget note: 1 read/search call(s) after "9 steps left"
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (167 s)

## R6-yaml-cpp-large-map – fail

- **fail** turn 1 · no result: nothing changed and nothing answered (no status)
- **fail** hidden tests: the agent changed nothing
- ok mode: task – expected task
