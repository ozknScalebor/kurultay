# Scenarios

5 scenarios: 4 pass, 0 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| J0-stop-analysis – Pause while the first analysis runs | ✅ pass | 1 min | task: stopped |
| J1-remove-columns – Remove two columns of one table (the change at its origin) | ✅ pass | 8 min | task: dry-run (2 files) |
| J2-why – A question about a problem, sent as a task | ✅ pass | 1 min | plan*: planned |
| J3-where – A question about the code, sent as a task | ✅ pass | 1 min | question*: answered |
| J4-tests-missing – Is anything missing in the unit tests? | ❌ fail | 45 min | plan*: stopped |

## J0-stop-analysis – pass

- ok stop: stopped 2.0 s after Pause (limit 20 s)
- ok no half analysis: no ARCHITECTURE.md from the stopped analysis

## J1-remove-columns – pass

- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok changed where expected: pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java changed
- ok broken build told: the agent was told early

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

## J4-tests-missing – fail

- **fail** answer: /SelectionTable/ NOT found in the answer
- ok mode: plan (switched from task) – expected plan or question
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
