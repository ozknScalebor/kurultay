# Scenarios

4 scenarios: 2 pass, 1 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| J5-plan-implement – Plan, then Implement | ✅ pass | 40 min | plan: planned → task: dry-run (2 files) |
| J6-step-budget – Few steps for a wide change: the agent must hear its budget and finish | ❌ fail | 8 min | task: dry-run (6 files) |
| J7-live-message – A message while the agent works | ⚠️ warn | 8 min | task: dry-run (2 files) |
| J8-stop-agent – Pause while the agent works | ✅ pass | 1 min | task: stopped |

## J5-plan-implement – pass

- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: RotateSelectionPane.java changed
- ok plan → implement: plan: planned → task (from the plan): dry-run

## J6-step-budget – fail

- **fail** turn 1 · step limit: 1 agent(s) hit the step limit with NO report: what it found is lost
- **warn** turn 1 · after the budget note: 8 tool call(s) after "3 steps left" – it went on exploring
- **warn** turn 1 · todo list: none of 4 items done at the end
- **fail** step limit: the step limit came without a report
- ok budget note: the agent was told its steps run out

## J7-live-message – warn

- **warn** turn 1 · repeated calls: run_command {"command":"cd /tmp/atp && javap -v org/apache/maven/plugins/antrun/AntRunMojo.class 2>/de ×2; run_command {"command":"export JAVA_HOME=/usr/lib/jvm/temurin-25-jdk-amd64 && export PATH=\"$JAVA_HOME ×2
- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: ExtractSelectionPane.java changed
- ok message read: the agent read the message while it worked

## J8-stop-agent – pass

- ok stop: stopped 2.0 s after Pause (limit 15 s)
