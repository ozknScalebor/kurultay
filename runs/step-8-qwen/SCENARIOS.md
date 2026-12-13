# Scenario step (qwen)

5 scenarios: 4 pass, 0 warn, 1 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| J2-why – A question about a problem | qwen | ✅ pass | 1 min | 1: answered |
| J4-tests-missing – Is anything missing in the unit tests? | qwen | ✅ pass | 1 min | 1: answered |
| J5-plan-implement – A plan, then "do it" in the same conversation | qwen | ✅ pass | 5 min | 1: answered → 2: done (2 files) |
| J7-live-message – A message while the agent works | qwen | ❌ fail | 1 min | 1: done (1 files) |
| J8-stop-agent – Pause while the agent works | qwen | ✅ pass | 1 min | 1: stopped |

## J2-why (qwen) – pass

- ok nothing changed: the project was not changed
- ok answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ found in the answer

## J4-tests-missing (qwen) – pass

- ok nothing changed: the project was not changed
- ok answer: /SelectionTable/ found in the answer

## J5-plan-implement (qwen) – pass

- ok changed where expected: RotateSelectionPane.java changed
- ok plan → change: 1: answered, nothing changed → 2: 2 files changed

## J7-live-message (qwen) – fail

- **fail** message while working: the message did not become a turn
- ok changed where expected: ExtractSelectionPane.java changed

## J8-stop-agent (qwen) – pass

- ok stop: stopped 2.0 s after Pause (limit 15 s)
