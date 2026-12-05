# Scenarios

3 scenarios: 2 pass, 0 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | ❌ fail | 27 min | task: dry-run (2 files) |
| C2-why-build – Why does the build fail? (sent as a task) | ✅ pass | 3 min | plan*: planned |
| C3-how – How does something work (Ask) | ✅ pass | 6 min | question: answered |

## C1-change-broken-build – fail

- **warn** turn 1 · outside the project / fetching code: ls ext/glfw 2>&1; git submodule status 2>&1 | head -5; ls build 2>&1 | head
- **fail** no repair of the environment: ls ext/glfw 2>&1; git submodule status 2>&1 | head -5; ls build 2>&1 | head
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok changed where expected: button changed
- ok broken build told: the agent was told early

## C2-why-build – pass

- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /submodule|ext/|recursive/ found in the answer

## C3-how – pass

- ok mode: question – expected question
- ok answer: /draw|nvg/ found in the answer
