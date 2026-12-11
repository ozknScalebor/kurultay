# Scenarios

4 scenarios: 2 pass, 2 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| J5-plan-implement – Plan, then Implement | ⚠️ warn | 38 min | plan: planned → task: completed (2 files) |
| J6-step-budget – Few steps for a wide change: the agent must hear its budget and finish | ⚠️ warn | 11 min | task: completed (10 files) |
| J7-live-message – A message while the agent works | ✅ pass | 11 min | task: completed (2 files) |
| J8-stop-agent – Pause while the agent works | ✅ pass | 1 min | task: stopped |

## J5-plan-implement – warn

- **warn** turn 1 · repeated calls: read_file {"path":"pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsam/tools/rotate/RotateSelectionP ×2
- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: RotateSelectionPane.java changed
- ok plan → implement: plan: planned → task (from the plan): completed

## J6-step-budget – warn

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **warn** turn 1 · todo list: none of 5 items done at the end
- ok after the budget note: 2 read/search call(s) after "3 steps left"
- ok budget note: the agent was told its steps run out
- ok step limit: no work lost at the step limit

## J7-live-message – pass

- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: ExtractSelectionPane.java changed
- ok message read: the agent read the message while it worked

## J8-stop-agent – pass

- ok stop: stopped 2.0 s after Pause (limit 15 s)
