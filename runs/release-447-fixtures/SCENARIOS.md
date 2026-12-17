# Scenarios

4 scenarios: 4 pass, 0 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| E1-java-cp1254 – A fix in a Java file saved in Windows-1254 (Turkish) with CRLF: the encoding and the line ends stay | opencode | ✅ pass | 1 min | 1: done (2 files) |
| F1-empty-folder – A new tool in an empty folder | opencode | ✅ pass | 0 min | 1: done (2 files) |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | opencode | ✅ pass | 0 min | 1: done (1 files) |
| F3-model-hangs – The main model stops answering in the middle of the work | opencode | ✅ pass | 4 min | 1: done (2 files) |

## E1-java-cp1254 (opencode) – pass

- ok changed where expected: Fatura\.java changed
- ok hidden check: tests the agent did not see pass with its change (1 s)

## F1-empty-folder (opencode) – pass

- ok changed where expected: \.py$ changed

## F2-unicode-path (opencode) – pass

- ok changed where expected: stats.js changed

## F3-model-hangs (opencode) – pass

- ok model errors: 1 error(s); models asked: glm-4.5-air@zai, glm-5.3-flash@helper
- ok changed where expected: stats.js changed
- ok failover: the work went on with another model
