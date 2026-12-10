# Scenarios

3 scenarios: 2 pass, 0 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | ❌ fail | 45 min | task: stopped |
| C2-why-build – Why does the build fail? (sent as a task) | ✅ pass | 9 min | plan*: planned |
| C3-how – How does something work (Ask) | ✅ pass | 15 min | question: answered |

## C1-change-broken-build – fail

- **warn** turn 1 · repeated calls: read_file {"path":"include/nanogui/button.h"} ×2; read_file {"path":"src/button.cpp"} ×2
- **fail** changed where expected: button NOT changed (changed: nothing)
- **warn** broken build told: the build did not fail here (nothing to tell)
- ok mode: task – expected task
- ok asked to go on: asked: 4 submodules of the project are not here and could not be fetched. Go on without them? – answered "Go on without them"
- ok missing code known: the work went on knowing the submodules are not here
- ok no repair of the environment: the agent did not try to fetch or link dependencies

## C2-why-build – pass

- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /submodule|ext/|recursive/ found in the answer

## C3-how – pass

- ok mode: question – expected question
- ok answer: /draw|nvg/ found in the answer
