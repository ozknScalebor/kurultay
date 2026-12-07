# Real-world problems

2 scenarios: 2 pass, 0 warn, 0 fail · solved (hidden tests): 2/2

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R14-libuv-udp-batch-send – UDP batch send skips datagrams (C, networking) | ✅ pass | 26 min | task: dry-run (3 files) |
| R15-libuv-fork-threadpool – Forked child crashes at exit joining the parent's threads (C, fork + threads) | ✅ pass | 11 min | task: dry-run (3 files) |

## R14-libuv-udp-batch-send – pass

- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (13 s)

## R15-libuv-fork-threadpool – pass

- ok after the budget note: 3 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (12 s)
