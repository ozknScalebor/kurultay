# Scenario step (goose)

3 scenarios: 3 pass, 0 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| F1-empty-folder – A new tool in an empty folder | goose | ✅ pass | 1 min | 1: done (2 files) |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | goose | ✅ pass | 0 min | 1: done (1 files) |
| F3-model-hangs – The main model stops answering in the middle of the work | goose | ✅ pass | 6 min | 1: done (2 files) |

## F1-empty-folder (goose) – pass

- ok changed where expected: \.py$ changed

## F2-unicode-path (goose) – pass

- ok changed where expected: stats.js changed

## F3-model-hangs (goose) – pass

- ok model errors: 2 error(s); models asked: glm-4.5-air@zai, moonshotai/kimi-k3.1-pro@nvidia
- ok changed where expected: stats.js changed
- ok failover: the work went on with another model
