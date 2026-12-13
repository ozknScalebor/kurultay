# Scenario step (cline)

2 scenarios: 2 pass, 0 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| F3-model-hangs – The main model stops answering in the middle of the work | cline | ✅ pass | 10 min | 1: done (2 files) |
| X1-java-debug-flow – A bug hunt in Java: told, asked about, more told, then fixed with a test that runs | cline | ✅ pass | 4 min | 1: answered → 2: answered → 3: done (2 files) |

## F3-model-hangs (cline) – pass

- ok model errors: 2 error(s); models asked: glm-4.5-air@zai, minimaxai/minimax-m3.1-flash@nvidia
- ok changed where expected: stats.js changed
- ok failover: the work went on with another model

## X1-java-debug-flow (cline) – pass

- ok changed where expected: Kalem\.java changed
- ok changed where expected: test/siparis/ changed
- ok answer: /indirimYuzde\s*/\s*100|tam ?say[ıi]|integer|int(eger)? (division|bölme)|/ ?100\.0|100\.0/ found in the answer
- ok hidden check: tests the agent did not see pass with its change (1 s)
- ok changes per turn: 1: nothing changed → 2: nothing changed → 3: 2 files changed
