# Scenarios

5 scenarios: 2 pass, 0 warn, 3 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| J0-stop-analysis – Pause while the first analysis runs | ✅ pass | 1 min | task: stopped |
| J1-remove-columns – Remove two columns of one table (the change at its origin) | ❌ fail | 37 min | task: failed |
| J2-why – A question about a problem, sent as a task | ❌ fail | 27 min | plan*: planned |
| J3-where – A question about the code, sent as a task | ✅ pass | 6 min | question*: answered |
| J4-tests-missing – Is anything missing in the unit tests? | ❌ fail | 1 min | plan*: planned |

## J0-stop-analysis – pass

- ok stop: stopped 2.0 s after Pause (limit 20 s)
- ok no half analysis: no ARCHITECTURE.md from the stopped analysis

## J1-remove-columns – fail

- **fail** turn 1 · no result: nothing changed and nothing answered (failed)
- **fail** changed where expected: pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java NOT changed (changed: nothing)
- **warn** broken build told: the build did not fail here (nothing to tell)
- ok mode: task – expected task

## J2-why – fail

- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- **fail** answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ NOT found in the answer
- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed

## J3-where – pass

- ok mode: question (switched from task) – expected question
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /[A-Z][A-Za-z]+(Service|Loader|Task|Data|Descriptor|Column|Table)/ found in the answer

## J4-tests-missing – fail

- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- **fail** answer: /SelectionTable/ NOT found in the answer
- ok mode: plan (switched from task) – expected plan or question
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
