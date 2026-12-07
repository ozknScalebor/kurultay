# Real-world problems

4 scenarios: 3 pass, 1 warn, 0 fail · solved (hidden tests): 4/4

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R2-fmt-long-double-precision – Wrong digits for long double values just below a power of 10 (C++, Dragon4) | ⚠️ warn | 39 min | task: dry-run (1 files) |
| R3-spdlog-hourly-rotation – Hourly log rotation follows the wall clock, not the message time (C++) | ✅ pass | 29 min | task: dry-run (3 files) |
| R4-cli11-locale – Option values depend on the global C++ locale (decimal comma) | ✅ pass | 29 min | task: dry-run (3 files) |
| R6-yaml-cpp-large-map – Loading a map with 200 000 keys takes minutes (C++, complexity, ABI) | ✅ pass | 25 min | task: dry-run (6 files) |

## R2-fmt-long-double-precision – warn

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **warn** turn 1 · todo list: none of 5 items done at the end
- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (36 s)

## R3-spdlog-hourly-rotation – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (150 s)

## R4-cli11-locale – pass

- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (169 s)

## R6-yaml-cpp-large-map – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (82 s)
