# Scenarios

5 scenarios: 5 pass, 0 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| J0-stop-analysis – Pause while the first analysis runs | ✅ pass | 1 min | task: stopped |
| J1-remove-columns – Remove two columns of one table (the change at its origin) | ✅ pass | 22 min | task: dry-run (2 files) |
| J2-why – A question about a problem, sent as a task | ✅ pass | 2 min | plan*: planned |
| J3-where – A question about the code, sent as a task | ✅ pass | 7 min | question*: answered |
| J4-tests-missing – Is anything missing in the unit tests? | ✅ pass | 9 min | plan*: planned |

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

## J4-tests-missing – pass

- ok after the budget note: 0 read/search call(s) after "7 steps left"
- ok mode: plan (switched from task) – expected plan or question
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /SelectionTable/ found in the answer
