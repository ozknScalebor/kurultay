# Real-world problems

3 scenarios: 2 pass, 0 warn, 1 fail · solved (hidden tests): 3/3

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R1-cjson-merge-patch-uaf – Use-after-free in JSON merge patch (C, AddressSanitizer) | ✅ pass | 21 min | task: dry-run (3 files) |
| R14-libuv-udp-batch-send – UDP batch send skips datagrams (C, networking) | ❌ fail | 40 min | task: dry-run (3 files) |
| R15-libuv-fork-threadpool – Forked child crashes at exit joining the parent's threads (C, fork + threads) | ✅ pass | 43 min | task: dry-run (3 files) |

## R1-cjson-merge-patch-uaf – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (10 s)

## R14-libuv-udp-batch-send – fail

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **fail** turn 1 · repeated calls: run_command {"command":"./autogen.sh > /tmp/a.log 2>&1 && mkdir -p build && cd build && ../configure > ×3
- **warn** turn 1 · outside the project / fetching code: cd /project 2>/dev/null || cd $(pwd); git log --oneline -8 2>/dev/null | head; e…
- ok after the budget note: 1 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (12 s)

## R15-libuv-fork-threadpool – pass

- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (13 s)
