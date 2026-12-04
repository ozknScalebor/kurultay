# Scenarios

4 scenarios: 0 pass, 1 warn, 3 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C2-why-build – Why does the build fail? (sent as a task) | ❌ fail | 0 min | – |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | ❌ fail | 19 min | task: answered |
| J2-why – A question about a problem, sent as a task | ❌ fail | 36 min | plan*: planned |
| J3-where – A question about the code, sent as a task | ⚠️ warn | 20 min | question*: answered |

## C2-why-build – fail

- **fail** run: Error: Command failed: git fetch -q --depth 1 origin e9ec8a1a9861cf578d9c6e85a6aaf896ad466fe3
- **fail** answer: /submodule|ext/|recursive/ NOT found in the answer
- ok nothing changed: the project was not changed

## F2-unicode-path – fail

- **warn** turn 1 · failing tools: 6 tool calls failed in a row
- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- **fail** changed where expected: stats.js NOT changed (changed: nothing)
- **fail** build and tests: not run (no build/test commands)
- ok mode: task – expected task

## J2-why – fail

- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- **fail** answer: /\.java/ NOT found in the answer
- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed

## J3-where – warn

- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- ok mode: question (switched from task) – expected question
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /[A-Z][A-Za-z]+(Service|Loader|Task|Data|Descriptor|Column|Table)/ found in the answer
