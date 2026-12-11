# Scenarios

3 scenarios: 2 pass, 0 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| F1-empty-folder – A new tool in an empty folder | ✅ pass | 8 min | task: completed (2 files) |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | ✅ pass | 3 min | task: completed (2 files) |
| F3-model-hangs – The main model stops answering in the middle of the work | ❌ fail | 4 min | task: completed (2 files) |

## F1-empty-folder – pass

- ok mode: task – expected task
- ok changed where expected: \.py$ changed

## F2-unicode-path – pass

- ok mode: task – expected task
- ok changed where expected: stats.js changed
- ok build and tests: passed

## F3-model-hangs – fail

- **fail** failover: no failover seen
- ok changed where expected: stats.js changed
