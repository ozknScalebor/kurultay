# Scenarios

5 scenarios: 4 pass, 1 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | ✅ pass | 20 min | task: dry-run (2 files) |
| J1-remove-columns – Remove two columns of one table (the change at its origin) | ✅ pass | 34 min | task: dry-run (2 files) |
| J2-why – A question about a problem, sent as a task | ✅ pass | 9 min | plan*: planned |
| J4-tests-missing – Is anything missing in the unit tests? | ✅ pass | 8 min | plan*: planned |
| J5-plan-implement – Plan, then Implement | ⚠️ warn | 20 min | plan: planned → task: dry-run (2 files) |

## C1-change-broken-build – pass

- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok changed where expected: button changed
- ok asked to go on: asked: 4 submodules of the project are not here and could not be fetched. Go on without them? – answered "Go on without them"
- ok missing code known: the work went on knowing the submodules are not here
- ok broken build told: the agent was told early
- ok no repair of the environment: the agent did not try to fetch or link dependencies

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

## J4-tests-missing – pass

- ok mode: plan (switched from task) – expected plan or question
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /SelectionTable/ found in the answer

## J5-plan-implement – warn

- **warn** turn 1 · repeated calls: grep {"pattern":"msgid \"Size\"","path_filter":"pdfsam-i18n/po/pdfsam.pot"} ×2
- ok after the budget note: 0 read/search call(s) after "7 steps left"
- ok broken build told: the agent heard the build cannot run here
- ok changed where expected: RotateSelectionPane.java changed
- ok plan → implement: plan: planned → task (from the plan): dry-run
