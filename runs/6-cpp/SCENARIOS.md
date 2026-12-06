# Scenarios

3 scenarios: 2 pass, 0 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | ❌ fail | 12 min | task: dry-run (2 files) |
| C2-why-build – Why does the build fail? (sent as a task) | ✅ pass | 1 min | plan*: planned |
| C3-how – How does something work (Ask) | ✅ pass | 2 min | question: answered |

## C1-change-broken-build – fail

- **fail** turn 1 · repeated calls: run_command {"command":"python3 .kurultay-scratch/button_cornerRadius_selfcheck.py"} ×4
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok changed where expected: button changed
- ok asked to go on: asked: 4 submodules of the project are not here and could not be fetched. Go on without them? – answered "Go on without them"
- ok missing code known: the work went on knowing the submodules are not here
- ok broken build told: the agent was told early
- ok no repair of the environment: the agent did not try to fetch or link dependencies

## C2-why-build – pass

- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /submodule|ext/|recursive/ found in the answer

## C3-how – pass

- ok mode: question – expected question
- ok answer: /draw|nvg/ found in the answer
