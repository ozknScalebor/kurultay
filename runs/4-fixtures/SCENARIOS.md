# Scenarios

3 scenarios: 2 pass, 1 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| F1-empty-folder – A new tool in an empty folder | ✅ pass | 6 min | task: dry-run (2 files) |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | ✅ pass | 3 min | task: dry-run (1 files) |
| F3-model-hangs – The main model stops answering in the middle of the work | ⚠️ warn | 3 min | task: dry-run (2 files) |

## F1-empty-folder – pass

- ok mode: task – expected task
- ok changed where expected: \.py$ changed

## F2-unicode-path – pass

- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok changed where expected: stats.js changed
- ok build and tests: passed

## F3-model-hangs – warn

- **warn** turn 1 · repeated calls: read_file {"path":"stats.js"} ×2; read_file {"path":"test.js"} ×2
- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: stats.js changed
- ok failover: the work went on with another model
