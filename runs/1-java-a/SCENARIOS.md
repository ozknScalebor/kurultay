# Scenarios

5 scenarios: 1 pass, 1 warn, 3 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| J0-stop-analysis – Pause while the first analysis runs | ✅ pass | 1 min | task: stopped |
| J1-remove-columns – Remove two columns of one table (the change at its origin) | ❌ fail | 45 min | task: stopped |
| J2-why – A question about a problem, sent as a task | ❌ fail | 2 min | plan*: planned |
| J3-where – A question about the code, sent as a task | ⚠️ warn | 0 min | question*: answered |
| J4-tests-missing – Is anything missing in the unit tests? | ❌ fail | 2 min | plan*: planned |

## J0-stop-analysis – pass

- ok stop: stopped 2.0 s after Pause (limit 20 s)
- ok no half analysis: no ARCHITECTURE.md from the stopped analysis

## J1-remove-columns – fail

- **warn** turn 1 · after the budget note: 25 tool call(s) after "9 steps left" – it went on exploring
- **fail** turn 1 · repeated calls: read_file {"path":"pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPan… ×20; read_file {"path":"pdfsam-tools/pdfsam-merge/src/test/java/org/pdfsam/tools/merge/MergeSelectionPan… ×21; read_file {"path":"pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/L… ×8; grep {"pattern":"newDescriptorNoPassword ×2; read_file {"path":"pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/S… ×5; grep {"pattern":"LongColumn","path_filter":"pdfsam-tools"} ×4
- **fail** changed where expected: pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java NOT changed (changed: nothing)
- **warn** broken build told: the build did not fail here (nothing to tell)
- ok mode: task – expected task

## J2-why – fail

- **fail** turn 1 · repeated calls: read_file {"path":"pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/S… ×3
- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /\.java/ found in the answer

## J3-where – warn

- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- ok mode: question (switched from task) – expected question
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /[A-Z][A-Za-z]+(Service|Loader|Task|Data|Descriptor|Column|Table)/ found in the answer

## J4-tests-missing – fail

- **fail** turn 1 · repeated calls: read_file {"path":"pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/S… ×2; read_file {"path":"pdfsam-ui-components/src/test/java/org/pdfsam/ui/components/selection/multiple/S… ×4; read_file {"path":"pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/D… ×2
- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /Test/ found in the answer
