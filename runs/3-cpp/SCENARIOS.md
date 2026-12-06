# Real-world problems

5 scenarios: 2 pass, 1 warn, 2 fail · solved (hidden tests): 3/5

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| I1-fmt-precision-cause – Look into: why are these long double digits wrong? (no change) | ✅ pass | 14 min | plan: planned |
| R2-fmt-long-double-precision – Wrong digits for long double values just below a power of 10 (C++, Dragon4) | ✅ pass | 28 min | task: dry-run (3 files) |
| R3-spdlog-hourly-rotation – Hourly log rotation follows the wall clock, not the message time (C++) | ❌ fail | 20 min | task: dry-run (3 files) |
| R4-cli11-locale – Option values depend on the global C++ locale (decimal comma) | ❌ fail | 20 min | task: dry-run (3 files) |
| R6-yaml-cpp-large-map – Loading a map with 200 000 keys takes minutes (C++, complexity, ABI) | ⚠️ warn | 23 min | task: dry-run (5 files) |

## I1-fmt-precision-cause – pass

- ok after the budget note: 0 read/search call(s) after "7 steps left"
- ok mode: plan – expected plan
- ok nothing changed: the project was not changed
- ok cause found: the answer names the cause the upstream fix removed

## R2-fmt-long-double-precision – pass

- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (36 s)

## R3-spdlog-hourly-rotation – fail

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **fail** hidden tests: the agent's change does not apply to a clean checkout: error: patch failed: tests/test_daily_logger.cpp:168 error: tests/test_daily_logger.cpp: patch does not apply
- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task

## R4-cli11-locale – fail

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **fail** hidden tests: the agent's change does not apply to a clean checkout: error: patch failed: tests/localeTest.cpp:45 error: tests/localeTest.cpp: patch does not apply
- ok after the budget note: 2 read/search call(s) after "9 steps left"
- ok mode: task – expected task

## R6-yaml-cpp-large-map – warn

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **warn** turn 1 · todo list: none of 6 items done at the end
- ok after the budget note: 2 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (84 s)
