# Scenarios

4 scenarios: 3 pass, 1 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| J5-plan-implement – A plan, then "do it" in the same conversation | opencode | ✅ pass | 21 min | 1: answered → 2: done (1 files) |
| J6-many-tools – A wide change across every tool: the agent finishes it | opencode | ⚠️ warn | 45 min | 1: stopped (6 files) |
| J7-live-message – A message while the agent works | opencode | ✅ pass | 1 min | 1: done (1 files) → 2: done (1 files) |
| J8-stop-agent – Pause while the agent works | opencode | ✅ pass | 1 min | 1: stopped (1 files) |

## J5-plan-implement (opencode) – pass

- ok changed where expected: RotateSelectionPane.java changed
- ok plan → change: 1: answered, nothing changed → 2: 1 files changed

## J6-many-tools (opencode) – warn

- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- ok changed where expected: SelectionPane\.java changed

## J7-live-message (opencode) – pass

- ok changed where expected: ExtractSelectionPane.java changed
- ok message while working: the message was the next turn

## J8-stop-agent (opencode) – pass

- ok stop: stopped 2.0 s after Pause (limit 15 s)
