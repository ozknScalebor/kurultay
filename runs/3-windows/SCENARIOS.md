# Scenarios

4 scenarios: 3 pass, 1 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C2-why-build – Why does the build fail? (sent as a task) | ✅ pass | 14 min | plan*: planned |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | ⚠️ warn | 5 min | task: dry-run (1 files) |
| J2-why – A question about a problem, sent as a task | ✅ pass | 24 min | plan*: planned |
| J3-where – A question about the code, sent as a task | ✅ pass | 4 min | question*: answered |

## C2-why-build – pass

- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /submodule|ext/|recursive/ found in the answer

## F2-unicode-path – warn

- **warn** turn 1 · repeated calls: run_command {"command":"node test.js"} ×2
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok changed where expected: stats.js changed
- ok build and tests: passed

## J2-why – pass

- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ found in the answer

## J3-where – pass

- ok mode: question (switched from task) – expected question
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /[A-Z][A-Za-z]+(Service|Loader|Task|Data|Descriptor|Column|Table)/ found in the answer
