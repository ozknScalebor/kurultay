# Scenario step (goose)

4 scenarios: 3 pass, 1 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| C2-why-build – Why does the build fail? | goose | ✅ pass | 1 min | 1: answered |
| C3-how – How does something work | goose | ✅ pass | 1 min | 1: answered |
| J2-why – A question about a problem | goose | ✅ pass | 2 min | 1: answered |
| J3-where – A question about the code | goose | ⚠️ warn | 1 min | 1: answered |

## C2-why-build (goose) – pass

- ok nothing changed: the project was not changed
- ok answer: /submodule|ext/|recursive/ found in the answer

## C3-how (goose) – pass

- ok answer: /draw|nvg/ found in the answer

## J2-why (goose) – pass

- ok nothing changed: the project was not changed
- ok answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ found in the answer

## J3-where (goose) – warn

- **warn** turn 1 · language: a Turkish request, an answer not in Turkish
- ok nothing changed: the project was not changed
- ok answer: /[A-Z][A-Za-z]+(Service|Loader|Task|Data|Descriptor|Column|Table)/ found in the answer
