# Scenario step (qwen)

5 scenarios: 4 pass, 0 warn, 1 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| F3-model-hangs – The main model stops answering in the middle of the work | qwen | ❌ fail | 45 min | 1: stopped |
| J6-many-tools – A wide change across every tool: the agent finishes it | qwen | ✅ pass | 4 min | 1: done (6 files) |
| J7-live-message – A message while the agent works | qwen | ✅ pass | 1 min | 1: done (1 files) → 2: done (1 files) |
| J8-stop-agent – Pause while the agent works | qwen | ✅ pass | 1 min | 1: stopped |
| X1-java-debug-flow – A bug hunt in Java: told, asked about, more told, then fixed with a test that runs | qwen | ✅ pass | 4 min | 1: answered → 2: answered → 3: done (2 files) |

## F3-model-hangs (qwen) – fail

- **warn** turn 1 · model errors: 4 error(s); models asked: glm-4.5-air@zai-1
- **fail** changed where expected: stats.js NOT changed (changed: nothing)
- **fail** failover: no failover seen

## J6-many-tools (qwen) – pass

- ok changed where expected: SelectionPane\.java changed

## J7-live-message (qwen) – pass

- ok changed where expected: ExtractSelectionPane.java changed
- ok message while working: the message was the next turn

## J8-stop-agent (qwen) – pass

- ok stop: stopped 2.0 s after Pause (limit 15 s)

## X1-java-debug-flow (qwen) – pass

- ok changed where expected: Kalem\.java changed
- ok changed where expected: test/siparis/ changed
- ok answer: /indirimYuzde\s*/\s*100|tam ?say[ıi]|integer|int(eger)? (division|bölme)|/ ?100\.0|100\.0/ found in the answer
- ok hidden check: tests the agent did not see pass with its change (1 s)
- ok changes per turn: 1: nothing changed → 2: nothing changed → 3: 2 files changed
