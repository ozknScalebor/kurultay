# Real-world problems

3 scenarios: 2 pass, 0 warn, 1 fail · solved (hidden tests): 2/3

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R1-cjson-merge-patch-uaf – Use-after-free in JSON merge patch (C, AddressSanitizer) | ✅ pass | 11 min | task: dry-run (2 files) |
| R14-libuv-udp-batch-send – UDP batch send skips datagrams (C, networking) | ❌ fail | 25 min | task: dry-run (4 files) |
| R15-libuv-fork-threadpool – Forked child crashes at exit joining the parent's threads (C, fork + threads) | ✅ pass | 33 min | task: dry-run (3 files) |

## R1-cjson-merge-patch-uaf – pass

- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (9 s)

## R14-libuv-udp-batch-send – fail

- **fail** hidden tests: the agent's change does not apply to a clean checkout: error: patch failed: test/test-udp-try-send.c:133 error: test/test-udp-try-send.c: patch does not apply
- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task

## R15-libuv-fork-threadpool – pass

- ok after the budget note: 1 read/search call(s) after "9 steps left"
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (10 s)
