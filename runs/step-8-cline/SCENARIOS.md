# Scenario step (cline)

5 scenarios: 3 pass, 2 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| J2-why – A question about a problem | cline | ✅ pass | 1 min | 1: answered |
| J4-tests-missing – Is anything missing in the unit tests? | cline | ✅ pass | 2 min | 1: answered |
| J5-plan-implement – A plan, then "do it" in the same conversation | cline | ✅ pass | 8 min | 1: answered → 2: done (1 files) |
| J7-live-message – A message while the agent works | cline | ⚠️ warn | 2 min | 1: done (1 files) → 2: done (1 files) |
| J8-stop-agent – Pause while the agent works | cline | ⚠️ warn | 1 min | 1: stopped |

## J2-why (cline) – pass

- ok nothing changed: the project was not changed
- ok answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ found in the answer

## J4-tests-missing (cline) – pass

- ok nothing changed: the project was not changed
- ok answer: /SelectionTable/ found in the answer

## J5-plan-implement (cline) – pass

- ok changed where expected: RotateSelectionPane.java changed
- ok plan → change: 1: answered, nothing changed → 2: 1 files changed

## J7-live-message (cline) – warn

- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- ok changed where expected: ExtractSelectionPane.java changed
- ok message while working: the message was the next turn

## J8-stop-agent (cline) – warn

- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- ok stop: stopped 2.0 s after Pause (limit 15 s)
