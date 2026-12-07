# Real-world problems

3 scenarios: 1 pass, 0 warn, 2 fail · solved (hidden tests): 1/3

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R1-cjson-merge-patch-uaf – Use-after-free in JSON merge patch (C, AddressSanitizer) | ✅ pass | 17 min | task: dry-run (2 files) |
| R14-libuv-udp-batch-send – UDP batch send skips datagrams (C, networking) | ❌ fail | 32 min | task: answered |
| R15-libuv-fork-threadpool – Forked child crashes at exit joining the parent's threads (C, fork + threads) | ❌ fail | 50 min | task: stopped |

## R1-cjson-merge-patch-uaf – pass

- ok mode: task – expected task
- ok hidden tests: the upstream tests pass with the agent's change (10 s)

## R14-libuv-udp-batch-send – fail

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **warn** turn 1 · todo list: none of 4 items done at the end
- **fail** hidden tests: the agent changed nothing
- ok after the budget note: 0 read/search call(s) after "9 steps left"
- ok mode: task – expected task

## R15-libuv-fork-threadpool – fail

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **fail** turn 1 · repeated calls: run_command {"command":"cd /home/runner/work/_temp/run-work/libuv-fork/libuv-fork && gcc -I include -o ×2; run_command {"command":"cd /home/runner/work/_temp/run-work/libuv-fork/libuv-fork && ls -la .kurultay- ×2; run_command {"command":"cd /home/runner/work/_temp/run-work/libuv-fork/libuv-fork && cat > .kurultay-s ×2; run_command {"command":"cd /home/runner/work/_temp/run-work/libuv-fork/libuv-fork && python3 - <<'PYEO ×3
- **warn** turn 1 · outside the project / fetching code: cd /home/user 2>/dev/null; ls; pwd
- **fail** hidden tests: the agent changed nothing
- ok after the budget note: 3 read/search call(s) after "9 steps left"
- ok mode: task – expected task
