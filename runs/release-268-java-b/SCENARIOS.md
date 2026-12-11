# Scenarios

4 scenarios: 3 pass, 1 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| J5-plan-implement – Plan, then Implement | ✅ pass | 53 min | plan: planned → task: dry-run (2 files) |
| J6-step-budget – Few steps for a wide change: the agent must hear its budget and finish | ⚠️ warn | 13 min | task: dry-run (11 files) |
| J7-live-message – A message while the agent works | ✅ pass | 7 min | task: dry-run (2 files) |
| J8-stop-agent – Pause while the agent works | ✅ pass | 1 min | task: stopped |

## J5-plan-implement – pass

- ok after the budget note: 0 read/search call(s) after "7 steps left"
- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: RotateSelectionPane.java changed
- ok plan → implement: plan: planned → task (from the plan): dry-run

## J6-step-budget – warn

- **warn** turn 1 · step limit: 2 agent(s) hit the step limit – with a report
- **warn** turn 1 · after the budget note: 5 read/search call(s) after "4 steps left" – it went on exploring
- **warn** turn 1 · todo list: none of 5 items done at the end
- ok broken build told: the agent heard the build cannot run here
- ok budget note: the agent was told its steps run out
- ok step limit: no work lost at the step limit

## J7-live-message – pass

- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: ExtractSelectionPane.java changed
- ok message read: the agent read the message while it worked

## J8-stop-agent – pass

- ok stop: stopped 2.0 s after Pause (limit 15 s)
