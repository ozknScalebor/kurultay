# Real-world problems

6 scenarios: 4 pass, 1 warn, 1 fail · solved (hidden tests): 5/6

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| I2-jsoup-shared-list-cause – Look into: why does empty() change an empty element? (no change) | ✅ pass | 3 min | plan: planned |
| R10-jsoup-shared-empty-list – Element.empty() modifies a shared empty child list (Java, shared state) | ✅ pass | 18 min | task: dry-run (2 files) |
| R11-commons-lang-null-map-entries – NPE in multiline recursive toString for null map entries (Java) | ✅ pass | 34 min | task: dry-run (4 files) |
| R7-jackson-async-keyword – Non-blocking JSON parser: keyword followed by '[' or '{' (Java, state machine) | ❌ fail | 33 min | task: dry-run (2 files) |
| R8-jackson-feed-boundary – Non-blocking JSON parser accepts '}' after ':' at a feed boundary (Java) | ⚠️ warn | 27 min | task: dry-run (3 files) |
| R9-gson-uri-null – The string "null" becomes a null URI/URL (Java, data loss) | ✅ pass | 19 min | task: dry-run (2 files) |

## I2-jsoup-shared-list-cause – pass

- ok mode: plan – expected plan
- ok nothing changed: the project was not changed
- ok cause found: the answer names the cause the upstream fix removed

## R10-jsoup-shared-empty-list – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (9 s)

## R11-commons-lang-null-map-entries – pass

- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (12 s)

## R7-jackson-async-keyword – fail

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **warn** turn 1 · todo list: none of 6 items done at the end
- **fail** hidden tests: the upstream tests fail with the agent's change – exit 1
- ok after the budget note: 3 read/search call(s) after "9 steps left"
- ok mode: task – expected task

## R8-jackson-feed-boundary – warn

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (10 s)

## R9-gson-uri-null – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (18 s)
