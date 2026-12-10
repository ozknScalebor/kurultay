# Scenarios

5 scenarios: 1 pass, 0 warn, 4 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | ❌ fail | 20 min | task: dry-run (2 files) |
| J1-remove-columns – Remove two columns of one table (the change at its origin) | ❌ fail | 45 min | task: stopped |
| J2-why – A question about a problem, sent as a task | ❌ fail | 16 min | plan*: failed |
| J4-tests-missing – Is anything missing in the unit tests? | ❌ fail | 12 min | question*: answered |
| J5-plan-implement – Plan, then Implement | ✅ pass | 23 min | plan: planned → task: dry-run (2 files) |

## C1-change-broken-build – fail

- **warn** turn 1 · failing tools: 6 tool calls failed in a row
- **warn** turn 1 · todo list: none of 5 items done at the end
- **fail** broken build told: the build cannot run here and the agent was not told
- ok mode: task – expected task
- ok changed where expected: button changed
- ok asked to go on: asked: 4 submodules of the project are not here and could not be fetched. Go on without them? – answered "Go on without them"
- ok missing code known: the work went on knowing the submodules are not here
- ok no repair of the environment: the agent did not try to fetch or link dependencies

## J1-remove-columns – fail

- **fail** changed where expected: pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java NOT changed (changed: nothing)
- **warn** broken build told: the build did not fail here (nothing to tell)
- ok mode: task – expected task

## J2-why – fail

- **fail** turn 1 · repeated calls: read_file {"path":"pdfsam-model/src/main/java/org/pdfsam/model/pdf/PdfDescriptorLoadingStatus.java"} ×6; read_file {"path":"pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/LoadingStat ×6; read_file {"path":"pdfsam-service/src/main/java/org/pdfsam/service/pdf/BookmarksLevelSAMBoxLoader.ja ×6; read_file {"path":"pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/Se ×6; search_code {"query":"descriptor.pages( set pages Platform.runLater loader"} ×6
- **fail** turn 1 · no result: nothing changed and nothing answered (failed)
- **fail** answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ NOT found in the answer
- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed

## J4-tests-missing – fail

- **fail** turn 1 · no answer: a question without an answer
- **fail** answer: /SelectionTable/ NOT found in the answer
- ok mode: question (switched from task) – expected plan or question
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed

## J5-plan-implement – pass

- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: RotateSelectionPane.java changed
- ok plan → implement: plan: planned → task (from the plan): dry-run
