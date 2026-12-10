# Scenarios

4 scenarios: 2 pass, 1 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| J5-plan-implement – Plan, then Implement | ❌ fail | 45 min | plan: stopped |
| J6-step-budget – Few steps for a wide change: the agent must hear its budget and finish | ⚠️ warn | 45 min | task: stopped |
| J7-live-message – A message while the agent works | ✅ pass | 14 min | task: dry-run (2 files) |
| J8-stop-agent – Pause while the agent works | ✅ pass | 1 min | task: stopped |

## J5-plan-implement – fail

- **fail** run: Error: there is no plan to implement
- **fail** changed where expected: RotateSelectionPane.java NOT changed (changed: nothing)
- **fail** plan → implement: plan: stopped

## J6-step-budget – warn

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- ok after the budget note: 4 read/search call(s) after "3 steps left"
- ok broken build told: the agent heard the build cannot run here
- ok budget note: the agent was told its steps run out
- ok step limit: no work lost at the step limit

## J7-live-message – pass

- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: ExtractSelectionPane.java changed
- ok message read: the agent read the message while it worked

## J8-stop-agent – pass

- ok stop: stopped 2.0 s after Pause (limit 15 s)
