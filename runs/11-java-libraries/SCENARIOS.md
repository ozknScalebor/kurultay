# Real-world problems

2 scenarios: 1 pass, 0 warn, 1 fail · solved (hidden tests): 1/2

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R7-jackson-async-keyword – Non-blocking JSON parser: keyword followed by '[' or '{' (Java, state machine) | ❌ fail | 25 min | task: dry-run (2 files) |
| R8-jackson-feed-boundary – Non-blocking JSON parser accepts '}' after ':' at a feed boundary (Java) | ✅ pass | 18 min | task: dry-run (3 files) |

## R7-jackson-async-keyword – fail

- **fail** hidden tests: the upstream tests fail with the agent's change – exit 1
- ok after the budget note: 2 read/search call(s) after "9 steps left"
- ok mode: task – expected task

## R8-jackson-feed-boundary – pass

- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (15 s)
