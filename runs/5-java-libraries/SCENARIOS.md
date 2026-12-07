# Real-world problems

6 scenarios: 3 pass, 0 warn, 3 fail · solved (hidden tests): 3/6

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| I2-jsoup-shared-list-cause – Look into: why does empty() change an empty element? (no change) | ✅ pass | 5 min | plan: planned |
| R10-jsoup-shared-empty-list – Element.empty() modifies a shared empty child list (Java, shared state) | ✅ pass | 33 min | task: dry-run (3 files) |
| R11-commons-lang-null-map-entries – NPE in multiline recursive toString for null map entries (Java) | ❌ fail | 52 min | task: – |
| R7-jackson-async-keyword – Non-blocking JSON parser: keyword followed by '[' or '{' (Java, state machine) | ❌ fail | 51 min | task: stopped |
| R8-jackson-feed-boundary – Non-blocking JSON parser accepts '}' after ':' at a feed boundary (Java) | ❌ fail | 51 min | task: stopped |
| R9-gson-uri-null – The string "null" becomes a null URI/URL (Java, data loss) | ✅ pass | 28 min | task: dry-run (2 files) |

## I2-jsoup-shared-list-cause – pass

- ok mode: plan – expected plan
- ok nothing changed: the project was not changed
- ok cause found: the answer names the cause the upstream fix removed

## R10-jsoup-shared-empty-list – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (14 s)

## R11-commons-lang-null-map-entries – fail

- **fail** turn 1 · no result: nothing changed and nothing answered (no status)
- **fail** hidden tests: the agent changed nothing
- ok mode: task – expected task

## R7-jackson-async-keyword – fail

- **fail** hidden tests: the agent changed nothing
- ok mode: task – expected task

## R8-jackson-feed-boundary – fail

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **fail** hidden tests: the agent changed nothing
- ok after the budget note: 1 read/search call(s) after "9 steps left"
- ok mode: task – expected task

## R9-gson-uri-null – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (29 s)
