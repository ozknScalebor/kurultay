# Real-world problems

3 scenarios: 1 pass, 1 warn, 1 fail · solved (hidden tests): 2/3

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R1-cjson-merge-patch-uaf – Use-after-free in JSON merge patch (C, AddressSanitizer) | ✅ pass | 23 min | task: dry-run (2 files) |
| R14-libuv-udp-batch-send – UDP batch send skips datagrams (C, networking) | ⚠️ warn | 24 min | task: dry-run (3 files) |
| R15-libuv-fork-threadpool – Forked child crashes at exit joining the parent's threads (C, fork + threads) | ❌ fail | 50 min | task: stopped |

## R1-cjson-merge-patch-uaf – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (10 s)

## R14-libuv-udp-batch-send – warn

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (12 s)

## R15-libuv-fork-threadpool – fail

- **warn** turn 1 · step limit: 3 agent(s) hit the step limit – with a report
- **warn** turn 1 · outside the project / fetching code: cd /workspace 2>/dev/null || cd $(pwd); git log --oneline -8 -- src/threadpool.c…
- **fail** hidden tests: the agent changed nothing
- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
