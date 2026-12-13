# Scenario step (qwen)

3 scenarios: 2 pass, 0 warn, 1 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| F1-empty-folder – A new tool in an empty folder | qwen | ✅ pass | 1 min | 1: done (2 files) |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | qwen | ✅ pass | 0 min | 1: done (1 files) |
| F3-model-hangs – The main model stops answering in the middle of the work | qwen | ❌ fail | 0 min | 1: done (2 files) |

## F1-empty-folder (qwen) – pass

- ok changed where expected: \.py$ changed

## F2-unicode-path (qwen) – pass

- ok changed where expected: stats.js changed

## F3-model-hangs (qwen) – fail

- **fail** failover: no failover seen
- ok changed where expected: stats.js changed
