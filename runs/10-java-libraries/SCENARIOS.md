# Real-world problems

3 scenarios: 1 pass, 0 warn, 2 fail · solved (hidden tests): 1/3

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R11-commons-lang-null-map-entries – NPE in multiline recursive toString for null map entries (Java) | ✅ pass | 25 min | task: dry-run (4 files) |
| R7-jackson-async-keyword – Non-blocking JSON parser: keyword followed by '[' or '{' (Java, state machine) | ❌ fail | 34 min | task: dry-run (2 files) |
| R8-jackson-feed-boundary – Non-blocking JSON parser accepts '}' after ':' at a feed boundary (Java) | ❌ fail | 23 min | task: dry-run (3 files) |

## R11-commons-lang-null-map-entries – pass

- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (15 s)

## R7-jackson-async-keyword – fail

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **fail** hidden tests: the upstream tests fail with the agent's change – exit 1
- ok after the budget note: 2 read/search call(s) after "9 steps left"
- ok mode: task – expected task

## R8-jackson-feed-boundary – fail

- **fail** hidden tests: the upstream tests fail with the agent's change – exit 1
- ok mode: task – expected task
