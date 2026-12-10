# Scenarios

3 scenarios: 3 pass, 0 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C2-why-build – Why does the build fail? (sent as a task) | ✅ pass | 13 min | plan*: planned |
| J2-why – A question about a problem, sent as a task | ✅ pass | 16 min | plan*: planned |
| J4-tests-missing – Is anything missing in the unit tests? | ✅ pass | 2 min | plan*: planned |

## C2-why-build – pass

- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /submodule|ext/|recursive/ found in the answer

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
