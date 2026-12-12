# Scenarios

5 scenarios: 4 pass, 0 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| J0-stop-analysis – Pause while the first analysis runs | ✅ pass | 2 min | 1: stopped |
| J1-remove-columns – Remove two columns of one table (the change at its origin) | ❌ fail | 12 min | 1: completed (1 files) |
| J2-why – A question about a problem | ✅ pass | 1 min | 1: answered |
| J3-where – A question about the code | ✅ pass | 0 min | 1: answered |
| J4-tests-missing – Is anything missing in the unit tests? | ✅ pass | 3 min | 1: answered |

## J0-stop-analysis – pass

- ok stop: stopped 2.0 s after Pause (limit 20 s)
- ok no half analysis: no ARCHITECTURE.md from the stopped analysis

## J1-remove-columns – fail

- **fail** turn 1 · broken build not told: the build cannot run here, the agent built and was never told
- **fail** broken build told: the build cannot run here and the agent was not told
- ok changed where expected: pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java changed

## J2-why – pass

- ok nothing changed: the project was not changed
- ok answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ found in the answer

## J3-where – pass

- ok nothing changed: the project was not changed
- ok answer: /[A-Z][A-Za-z]+(Service|Loader|Task|Data|Descriptor|Column|Table)/ found in the answer

## J4-tests-missing – pass

- ok nothing changed: the project was not changed
- ok answer: /SelectionTable/ found in the answer
