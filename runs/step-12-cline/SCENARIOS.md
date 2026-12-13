# Scenario step (cline)

3 scenarios: 2 pass, 0 warn, 1 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| F1-empty-folder – A new tool in an empty folder | cline | ✅ pass | 2 min | 1: done (2 files) |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | cline | ✅ pass | 0 min | 1: done (1 files) |
| F3-model-hangs – The main model stops answering in the middle of the work | cline | ❌ fail | 1 min | 1: done (2 files) |

## F1-empty-folder (cline) – pass

- ok changed where expected: \.py$ changed

## F2-unicode-path (cline) – pass

- ok changed where expected: stats.js changed

## F3-model-hangs (cline) – fail

- **fail** failover: no failover seen
- ok changed where expected: stats.js changed
