# Scenario step (goose)

5 scenarios: 3 pass, 1 warn, 1 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| J2-why – A question about a problem | goose | ✅ pass | 1 min | 1: answered |
| J4-tests-missing – Is anything missing in the unit tests? | goose | ✅ pass | 1 min | 1: answered |
| J5-plan-implement – A plan, then "do it" in the same conversation | goose | ⚠️ warn | 21 min | 1: answered → 2: done (1 files) |
| J7-live-message – A message while the agent works | goose | ✅ pass | 2 min | 1: done (1 files) → 2: done (1 files) |
| J8-stop-agent – Pause while the agent works | goose | ❌ fail | 1 min | – |

## J2-why (goose) – pass

- ok nothing changed: the project was not changed
- ok answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ found in the answer

## J4-tests-missing (goose) – pass

- ok nothing changed: the project was not changed
- ok answer: /SelectionTable/ found in the answer

## J5-plan-implement (goose) – warn

- **warn** turn 2 · repeated commands: mvn -q -pl pdfsam-tools/pdfsam-rotate -am test ×2; set JAVA_HOME=C:\hostedtoolcache\windows\Java_Temurin-Hotspot_jdk\25.0.5-100000002.0\x64&  ×2
- ok changed where expected: RotateSelectionPane.java changed
- ok plan → change: 1: answered, nothing changed → 2: 1 files changed

## J7-live-message (goose) – pass

- ok changed where expected: ExtractSelectionPane.java changed
- ok message while working: the message was the next turn

## J8-stop-agent (goose) – fail

- **fail** run: Error: nothing waits for an answer
- **fail** stop: no stop measured
