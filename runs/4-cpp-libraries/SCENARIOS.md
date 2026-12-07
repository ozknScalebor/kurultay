# Real-world problems

5 scenarios: 2 pass, 0 warn, 3 fail · solved (hidden tests): 2/5

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| I1-fmt-precision-cause – Look into: why are these long double digits wrong? (no change) | ✅ pass | 38 min | plan: planned |
| R2-fmt-long-double-precision – Wrong digits for long double values just below a power of 10 (C++, Dragon4) | ❌ fail | 49 min | task: dry-run (1 files) |
| R3-spdlog-hourly-rotation – Hourly log rotation follows the wall clock, not the message time (C++) | ✅ pass | 30 min | task: dry-run (4 files) |
| R4-cli11-locale – Option values depend on the global C++ locale (decimal comma) | ❌ fail | 27 min | task: dry-run (4 files) |
| R6-yaml-cpp-large-map – Loading a map with 200 000 keys takes minutes (C++, complexity, ABI) | ❌ fail | 41 min | task: answered |

## I1-fmt-precision-cause – pass

- ok after the budget note: 4 read/search call(s) after "7 steps left"
- ok mode: plan – expected plan
- ok nothing changed: the project was not changed
- ok cause found: the answer names the cause the upstream fix removed

## R2-fmt-long-double-precision – fail

- **warn** turn 1 · step limit: 2 agent(s) hit the step limit – with a report
- **warn** turn 1 · repeated calls: run_command {"command":"cd .kurultay-scratch && python3 - <<'EOF'\nfrom decimal import Decimal, getcon ×2; run_command {"command":"cd .kurultay-scratch && python3 - <<'EOF'\np = 'include/fmt/format.h'\nsrc = o ×2
- **warn** turn 1 · todo list: none of 6 items done at the end
- **fail** hidden tests: the upstream tests fail with the agent's change – exit 1
- ok after the budget note: 1 read/search call(s) after "9 steps left"
- ok mode: task – expected task

## R3-spdlog-hourly-rotation – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (108 s)

## R4-cli11-locale – fail

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **fail** hidden tests: the upstream tests fail with the agent's change – exit 2
- ok after the budget note: 2 read/search call(s) after "9 steps left"
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task

## R6-yaml-cpp-large-map – fail

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **warn** turn 1 · repeated calls: run_command {"command":"cd /home/runner/work/_temp/run-work/yaml-cpp-perf/yaml-cpp-perf && rm -rf .kur ×2; run_command {"command":"cd /home/runner/work/_temp/run-work/yaml-cpp-perf/yaml-cpp-perf/.kurultay-scra ×2
- **warn** turn 1 · failing tools: 5 tool calls failed in a row
- **warn** turn 1 · todo list: none of 5 items done at the end
- **fail** hidden tests: the agent changed nothing
- ok after the budget note: 3 read/search call(s) after "9 steps left"
- ok mode: task – expected task
