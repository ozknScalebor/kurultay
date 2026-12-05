# Scenarios

4 scenarios: 2 pass, 2 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| J5-plan-implement – Plan, then Implement | ✅ pass | 23 min | plan: planned → task: dry-run (2 files) |
| J6-step-budget – Few steps for a wide change: the agent must hear its budget and finish | ⚠️ warn | 7 min | task: dry-run (6 files) |
| J7-live-message – A message while the agent works | ⚠️ warn | 6 min | task: dry-run (2 files) |
| J8-stop-agent – Pause while the agent works | ✅ pass | 1 min | task: stopped |

## J5-plan-implement – pass

- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: RotateSelectionPane.java changed
- ok plan → implement: plan: planned → task (from the plan): dry-run

## J6-step-budget – warn

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- ok after the budget note: 0 read/search call(s) after "3 steps left"
- ok budget note: the agent was told its steps run out
- ok step limit: no work lost at the step limit

## J7-live-message – warn

- **warn** turn 1 · repeated calls: read_file {"path":"pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelecti ×2; read_file {"path":"pdfsam-tools/pdfsam-extract/src/test/java/org/pdfsam/tools/extract/ExtractSelecti ×2
- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: ExtractSelectionPane.java changed
- ok message read: the agent read the message while it worked

## J8-stop-agent – pass

- ok stop: stopped 2.0 s after Pause (limit 15 s)
