# Scenario step (goose)

2 scenarios: 2 pass, 0 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| J7-live-message – A message while the agent works | goose | ✅ pass | 2 min | 1: done (1 files) → 2: done (1 files) |
| J8-stop-agent – Pause while the agent works | goose | ✅ pass | 1 min | 1: stopped |

## J7-live-message (goose) – pass

- ok changed where expected: ExtractSelectionPane.java changed
- ok message while working: the message was the next turn

## J8-stop-agent (goose) – pass

- ok stop: stopped 2.0 s after Pause (limit 15 s)
