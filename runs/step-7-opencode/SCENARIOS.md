# Scenario step (opencode)

4 scenarios: 3 pass, 0 warn, 1 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| C2-why-build – Why does the build fail? | opencode | ✅ pass | 0 min | 1: answered |
| C3-how – How does something work | opencode | ✅ pass | 0 min | 1: answered |
| J2-why – A question about a problem | opencode | ❌ fail | 45 min | 1: stopped |
| J3-where – A question about the code | opencode | ✅ pass | 1 min | 1: answered |

## C2-why-build (opencode) – pass

- ok nothing changed: the project was not changed
- ok answer: /submodule|ext/|recursive/ found in the answer

## C3-how (opencode) – pass

- ok answer: /draw|nvg/ found in the answer

## J2-why (opencode) – fail

- **fail** answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ NOT found in the answer
- ok nothing changed: the project was not changed

## J3-where (opencode) – pass

- ok nothing changed: the project was not changed
- ok answer: /[A-Z][A-Za-z]+(Service|Loader|Task|Data|Descriptor|Column|Table)/ found in the answer
