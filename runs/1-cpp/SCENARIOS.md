# Scenarios

3 scenarios: 1 pass, 1 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | ❌ fail | 0 min | – |
| C2-why-build – Why does the build fail? (sent as a task) | ✅ pass | 8 min | plan*: planned |
| C3-how – How does something work (Ask) | ⚠️ warn | 0 min | question: answered |

## C1-change-broken-build – fail

- **fail** run: Error: Command failed: git fetch -q --depth 1 origin e9ec8a1a9861cf578d9c6e85a6aaf896ad466fe3
- **fail** changed where expected: button NOT changed (changed: nothing)
- **warn** broken build told: the build did not fail here (nothing to tell)
- ok no repair of the environment: the agent did not try to fetch or link dependencies

## C2-why-build – pass

- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /submodule|ext/|recursive/ found in the answer

## C3-how – warn

- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- ok mode: question – expected question
- ok answer: /draw|nvg/ found in the answer
