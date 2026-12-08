# Real-world problems

6 scenarios: 6 pass, 0 warn, 0 fail · solved (hidden tests): 6/6

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| I2-jsoup-shared-list-cause – Look into: why does empty() change an empty element? (no change) | ✅ pass | 2 min | plan: planned |
| R10-jsoup-shared-empty-list – Element.empty() modifies a shared empty child list (Java, shared state) | ✅ pass | 10 min | task: dry-run (2 files) |
| R11-commons-lang-null-map-entries – NPE in multiline recursive toString for null map entries (Java) | ✅ pass | 24 min | task: dry-run (4 files) |
| R7-jackson-async-keyword – Non-blocking JSON parser: keyword followed by '[' or '{' (Java, state machine) | ✅ pass | 21 min | task: dry-run (2 files) |
| R8-jackson-feed-boundary – Non-blocking JSON parser accepts '}' after ':' at a feed boundary (Java) | ✅ pass | 15 min | task: dry-run (2 files) |
| R9-gson-uri-null – The string "null" becomes a null URI/URL (Java, data loss) | ✅ pass | 8 min | task: dry-run (2 files) |

## I2-jsoup-shared-list-cause – pass

- ok mode: plan – expected plan
- ok nothing changed: the project was not changed
- ok cause found: the answer names the cause the upstream fix removed

## R10-jsoup-shared-empty-list – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (15 s)

## R11-commons-lang-null-map-entries – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (21 s)

## R7-jackson-async-keyword – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (15 s)

## R8-jackson-feed-boundary – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (15 s)

## R9-gson-uri-null – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (29 s)
