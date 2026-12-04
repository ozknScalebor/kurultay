# Scenarios

4 scenarios: 1 pass, 1 warn, 2 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| J5-plan-implement – Plan, then Implement | ⚠️ warn | 35 min | plan: planned → task: dry-run (2 files) |
| J6-step-budget – Few steps for a wide change: the agent must hear its budget and finish | ❌ fail | 5 min | task: dry-run (5 files) |
| J7-live-message – A message while the agent works | ❌ fail | 8 min | task: dry-run (2 files) |
| J8-stop-agent – Pause while the agent works | ✅ pass | 1 min | task: stopped |

## J5-plan-implement – warn

- **warn** turn 2 · outside the project / fetching code: cd /home/runner/work/_temp/scenario-work/pdfsam/pdfsam && git status --porcelain…
- **warn** turn 2 · language: a Turkish request, an answer not in Turkish
- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: RotateSelectionPane.java changed
- ok plan → implement: plan: planned → task (from the plan): dry-run

## J6-step-budget – fail

- **warn** turn 1 · step limit: 1 agent(s) hit the step limit – with a report
- **fail** turn 1 · repeated calls: read_file {"path":"pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/S… ×3
- ok after the budget note: 3 tool call(s) after "3 steps left"
- ok budget note: the agent was told its steps run out
- ok step limit: no work lost at the step limit

## J7-live-message – fail

- **warn** turn 1 · after the budget note: 7 tool call(s) after "9 steps left" – it went on exploring
- **fail** turn 1 · repeated calls: read_file {"path":"pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/S… ×2; run_command {"command":"export JAVA_HOME=/usr/lib/jvm/temurin-25-jdk-amd64; xvfb-run mvn -Djava.awt.he ×2; run_command {"command":"export JAVA_HOME=/usr/lib/jvm/temurin-25-jdk-amd64; xvfb-run mvn -Djava.awt.he ×4
- **fail** turn 1 · broken build not told: the build cannot run here, the agent built and was never told
- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- ok changed where expected: ExtractSelectionPane.java changed
- ok message read: the agent read the message while it worked

## J8-stop-agent – pass

- ok stop: stopped 2.0 s after Pause (limit 15 s)
