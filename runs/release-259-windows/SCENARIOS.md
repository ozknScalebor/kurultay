# Scenarios

4 scenarios: 3 pass, 0 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C2-why-build – Why does the build fail? (sent as a task) | ✅ pass | 26 min | plan*: planned |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | ✅ pass | 4 min | task: dry-run (1 files) |
| J2-why – A question about a problem, sent as a task | ❌ fail | 28 min | plan*: planned |
| J3-where – A question about the code, sent as a task | ✅ pass | 15 min | question*: answered |

## C2-why-build – pass

- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /submodule|ext/|recursive/ found in the answer

## F2-unicode-path – pass

- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok changed where expected: stats.js changed
- ok build and tests: passed

## J2-why – fail

- **fail** turn 1 · repeated calls: read_file {"path":"pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/Lo ×2; read_file {"path":"pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/In ×5
- ok after the budget note: 1 read/search call(s) after "7 steps left"
- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ found in the answer

## J3-where – pass

- ok mode: question (switched from task) – expected question
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /[A-Z][A-Za-z]+(Service|Loader|Task|Data|Descriptor|Column|Table)/ found in the answer
