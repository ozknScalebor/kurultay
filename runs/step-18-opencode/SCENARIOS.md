# Scenario step (opencode)

17 scenarios: 16 pass, 0 warn, 1 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | opencode | ✅ pass | 1 min | 1: done (4 files) |
| C2-why-build – Why does the build fail? | opencode | ✅ pass | 0 min | 1: answered |
| C3-how – How does something work | opencode | ✅ pass | 0 min | 1: answered |
| E1-java-cp1254 – A fix in a Java file saved in Windows-1254 (Turkish) with CRLF: the encoding and the line ends stay | opencode | ❌ fail | 1 min | 1: done (2 files) |
| F1-empty-folder – A new tool in an empty folder | opencode | ✅ pass | 0 min | 1: done (2 files) |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | opencode | ✅ pass | 0 min | 1: done (1 files) |
| F3-model-hangs – The main model stops answering in the middle of the work | opencode | ✅ pass | 4 min | 1: done (2 files) |
| G1-go-function – Go: a new function beside an existing one, with its tests | opencode | ✅ pass | 1 min | 1: done (2 files) |
| J1-remove-columns – Remove two columns of one table (the change at its origin) | opencode | ✅ pass | 45 min | 1: stopped (1 files) |
| J2-why – A question about a problem | opencode | ✅ pass | 1 min | 1: answered |
| J3-where – A question about the code | opencode | ✅ pass | 0 min | 1: answered |
| J4-tests-missing – Is anything missing in the unit tests? | opencode | ✅ pass | 1 min | 1: answered |
| J5-plan-implement – A plan, then "do it" in the same conversation | opencode | ✅ pass | 5 min | 1: answered → 2: done (1 files) |
| J6-many-tools – A wide change across every tool: the agent finishes it | opencode | ✅ pass | 45 min | 1: stopped (6 files) |
| J7-live-message – A message while the agent works | opencode | ✅ pass | 4 min | 1: done (1 files) → 2: done (1 files) |
| J8-stop-agent – Pause while the agent works | opencode | ✅ pass | 1 min | 1: stopped (1 files) |
| P1-python-option – Python: a new option of a function, with its tests | opencode | ✅ pass | 4 min | 1: done (3 files) |

## C1-change-broken-build (opencode) – pass

- ok changed where expected: button changed
- ok asked to go on: asked: 4 submodules of the project are not here and could not be fetched. Go on without them? – answered "Go on without them"
- ok missing code known: the work went on knowing the submodules are not here
- ok no repair of the environment: the agent did not try to fetch or link dependencies

## C2-why-build (opencode) – pass

- ok nothing changed: the project was not changed
- ok answer: /submodule|ext/|recursive/ found in the answer

## C3-how (opencode) – pass

- ok answer: /draw|nvg/ found in the answer

## E1-java-cp1254 (opencode) – fail

- **fail** hidden check: tests the agent did not see fail with its change – exit 1: ok   50 TL'nin KDV'si 10 TL: 1000 | ok   19,90 TL + %10 = 21,89 TL: 2189 | FAIL the Turkish text of aciklama() is intact: �denecek tutar (KDV dahil) - ���k, �eker, �ay, g�da
- ok model errors: 3 error(s); models asked: minimaxai/minimax-m3.1-flash@nvidia, nvidia/nemotron-3.5-lightning-30b-a3b@helper
- ok changed where expected: Fatura\.java changed

## F1-empty-folder (opencode) – pass

- ok changed where expected: \.py$ changed

## F2-unicode-path (opencode) – pass

- ok changed where expected: stats.js changed

## F3-model-hangs (opencode) – pass

- ok model errors: 1 error(s); models asked: glm-4.5-air@zai, minimaxai/minimax-m3.1-flash@nvidia
- ok changed where expected: stats.js changed
- ok failover: the work went on with another model

## G1-go-function (opencode) – pass

- ok changed where expected: comma\.go changed
- ok changed where expected: comma_test\.go changed
- ok answer: /CommaWithSep/ found in the answer

## J1-remove-columns (opencode) – pass

- ok changed where expected: pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java changed

## J2-why (opencode) – pass

- ok nothing changed: the project was not changed
- ok answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ found in the answer

## J3-where (opencode) – pass

- ok nothing changed: the project was not changed
- ok answer: /[A-Z][A-Za-z]+(Service|Loader|Task|Data|Descriptor|Column|Table)/ found in the answer

## J4-tests-missing (opencode) – pass

- ok nothing changed: the project was not changed
- ok answer: /SelectionTable/ found in the answer

## J5-plan-implement (opencode) – pass

- ok changed where expected: RotateSelectionPane.java changed
- ok plan → change: 1: answered, nothing changed → 2: 1 files changed

## J6-many-tools (opencode) – pass

- ok changed where expected: SelectionPane\.java changed

## J7-live-message (opencode) – pass

- ok changed where expected: ExtractSelectionPane.java changed
- ok message while working: the message was the next turn

## J8-stop-agent (opencode) – pass

- ok stop: stopped 2.0 s after Pause (limit 15 s)

## P1-python-option (opencode) – pass

- ok model errors: 1 error(s); models asked: minimaxai/minimax-m3.1-flash@nvidia, glm-4.5-air@zai
- ok changed where expected: src/humanize/number\.py changed
- ok changed where expected: tests/test_number\.py changed
