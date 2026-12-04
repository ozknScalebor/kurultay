# Scenarios

3 scenarios: 0 pass, 3 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| F1-empty-folder – A new tool in an empty folder | ⚠️ warn | 8 min | task: dry-run (2 files) |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | ⚠️ warn | 5 min | task: dry-run (2 files) |
| F3-model-hangs – The main model stops answering in the middle of the work | ⚠️ warn | 5 min | task: dry-run (2 files) |

## F1-empty-folder – warn

- **warn** turn 1 · repeated calls: run_command {"command":"python3 .kurultay-scratch/selfcheck.py"} ×2
- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- ok mode: task – expected task
- ok changed where expected: \.py$ changed

## F2-unicode-path – warn

- **warn** turn 1 · repeated calls: run_command {"command":"node test.js; echo \"exit=$?\""} ×2
- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- ok mode: task – expected task
- ok changed where expected: stats.js changed
- ok build and tests: passed

## F3-model-hangs – warn

- **warn** turn 1 · repeated calls: read_file {"path":"stats.js"} ×2; read_file {"path":"test.js"} ×2
- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- ok changed where expected: stats.js changed
- ok failover: the work went on with another model
