# Real-world problems

3 scenarios: 3 pass, 0 warn, 0 fail · solved (hidden tests): 3/3

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R1-cjson-merge-patch-uaf – Use-after-free in JSON merge patch (C, AddressSanitizer) | ✅ pass | 23 min | task: dry-run (2 files) |
| R14-libuv-udp-batch-send – UDP batch send skips datagrams (C, networking) | ✅ pass | 16 min | task: dry-run (3 files) |
| R15-libuv-fork-threadpool – Forked child crashes at exit joining the parent's threads (C, fork + threads) | ✅ pass | 9 min | task: dry-run (3 files) |

## R1-cjson-merge-patch-uaf – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (12 s)

## R14-libuv-udp-batch-send – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (16 s)

## R15-libuv-fork-threadpool – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (15 s)
