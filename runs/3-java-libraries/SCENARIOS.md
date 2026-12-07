# Real-world problems

6 scenarios: 4 pass, 1 warn, 1 fail · solved (hidden tests): 5/6

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| I2-jsoup-shared-list-cause – Look into: why does empty() change an empty element? (no change) | ✅ pass | 3 min | plan: planned |
| R10-jsoup-shared-empty-list – Element.empty() modifies a shared empty child list (Java, shared state) | ⚠️ warn | 13 min | task: dry-run (2 files) |
| R11-commons-lang-null-map-entries – NPE in multiline recursive toString for null map entries (Java) | ✅ pass | 38 min | task: dry-run (4 files) |
| R7-jackson-async-keyword – Non-blocking JSON parser: keyword followed by '[' or '{' (Java, state machine) | ❌ fail | 36 min | task: dry-run (2 files) |
| R8-jackson-feed-boundary – Non-blocking JSON parser accepts '}' after ':' at a feed boundary (Java) | ✅ pass | 22 min | task: dry-run (3 files) |
| R9-gson-uri-null – The string "null" becomes a null URI/URL (Java, data loss) | ✅ pass | 19 min | task: dry-run (2 files) |

## I2-jsoup-shared-list-cause – pass

- ok mode: plan – expected plan
- ok nothing changed: the project was not changed
- ok cause found: the answer names the cause the upstream fix removed

## R10-jsoup-shared-empty-list – warn

- **warn** turn 1 · repeated calls: run_command {"command":"rm -rf .kurultay-scratch/main && mkdir -p .kurultay-scratch/main && SPECIFY_JA ×2; run_command {"command":"cd .kurultay-scratch && M2=~/.m2/repository && \\\nJARS=$(ls $M2/org/junit/jup ×2
- ok after the budget note: 2 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (11 s)

## R11-commons-lang-null-map-entries – pass

- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (16 s)

## R7-jackson-async-keyword – fail

- **warn** turn 1 · step limit: 2 agent(s) hit the step limit – with a report
- **warn** turn 1 · after the budget note: 6 read/search call(s) after "9 steps left" – it went on exploring
- **warn** turn 1 · todo list: none of 6 items done at the end
- **fail** hidden tests: the upstream tests fail with the agent's change – exit 1
- ok mode: task – expected task

## R8-jackson-feed-boundary – pass

- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (11 s)

## R9-gson-uri-null – pass

- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (24 s)
