# Scenarios

4 scenarios: 4 pass, 0 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| C2-why-build – Why does the build fail? | opencode | ✅ pass | 0 min | 1: answered |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | opencode | ✅ pass | 0 min | 1: done (1 files) |
| J2-why – A question about a problem | opencode | ✅ pass | 1 min | 1: answered |
| J3-where – A question about the code | opencode | ✅ pass | 0 min | 1: answered |

## C2-why-build (opencode) – pass

- ok nothing changed: the project was not changed
- ok answer: /submodule|ext/|recursive/ found in the answer

## F2-unicode-path (opencode) – pass

- ok changed where expected: stats.js changed

## J2-why (opencode) – pass

- ok nothing changed: the project was not changed
- ok answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ found in the answer

## J3-where (opencode) – pass

- ok nothing changed: the project was not changed
- ok answer: /[A-Z][A-Za-z]+(Service|Loader|Task|Data|Descriptor|Column|Table)/ found in the answer
