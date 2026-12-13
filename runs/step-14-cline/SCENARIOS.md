# Scenario step (cline)

3 scenarios: 2 pass, 0 warn, 1 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| F3-model-hangs – The main model stops answering in the middle of the work | cline | ✅ pass | 14 min | 1: done (2 files) |
| X1-java-debug-flow – A bug hunt in Java: told, asked about, more told, then fixed with a test that runs | cline | ❌ fail | 3 min | 1: answered → 2: answered → 3: done (2 files) |
| X2-cpp-debug-flow – A bug hunt in C++: told, asked about, more told, then fixed with a test that runs | cline | ✅ pass | 2 min | 1: answered → 2: answered → 3: done (2 files) |

## F3-model-hangs (cline) – pass

- ok model errors: 3 error(s); models asked: glm-4.5-air@zai, moonshotai/kimi-k3.1-pro@nvidia
- ok changed where expected: stats.js changed
- ok failover: the work went on with another model

## X1-java-debug-flow (cline) – fail

- **warn** turn 1 · repeated commands: [object Object] ×2
- **fail** turn 2 · repeated commands: [object Object] ×4
- ok changed where expected: Kalem\.java changed
- ok changed where expected: test/siparis/ changed
- ok answer: /indirimYuzde\s*/\s*100|tam ?say[ıi]|integer|int(eger)? (division|bölme)|/ ?100\.0|100\.0/ found in the answer
- ok hidden check: tests the agent did not see pass with its change (2 s)
- ok changes per turn: 1: nothing changed → 2: nothing changed → 3: 2 files changed

## X2-cpp-debug-flow (cline) – pass

- ok changed where expected: ring\.hpp changed
- ok changed where expected: tests/ changed
- ok answer: /count_|size\(\)|N\b|kapasite|capacity|eleman sayısı|örnek sayısı/ found in the answer
- ok hidden check: tests the agent did not see pass with its change (0 s)
- ok changes per turn: 1: nothing changed → 2: nothing changed → 3: 2 files changed
