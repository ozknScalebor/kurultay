# Scenarios

3 scenarios: 3 pass, 0 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| F1-empty-folder – A new tool in an empty folder | ✅ pass | 15 min | task: dry-run (2 files) |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | ✅ pass | 9 min | task: dry-run (2 files) |
| F3-model-hangs – The main model stops answering in the middle of the work | ✅ pass | 14 min | task: dry-run (2 files) |

## F1-empty-folder – pass

- ok mode: task – expected task
- ok changed where expected: \.py$ changed

## F2-unicode-path – pass

- ok mode: task – expected task
- ok changed where expected: stats.js changed
- ok build and tests: passed

## F3-model-hangs – pass

- ok changed where expected: stats.js changed
- ok failover: the work went on with another model
