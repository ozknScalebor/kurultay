# Scenarios

4 scenarios: 1 pass, 2 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C2-why-build – Why does the build fail? (sent as a task) | ❌ fail | 1 min | – |
| F2-unicode-path – A fix in a folder with spaces and Turkish letters | ⚠️ warn | 6 min | task: dry-run (1 files) |
| J2-why – A question about a problem, sent as a task | ⚠️ warn | 26 min | plan*: planned |
| J3-where – A question about the code, sent as a task | ✅ pass | 1 min | question*: answered |

## C2-why-build – fail

- **fail** run: Error: git fetch https://github.com/wjakob/nanogui failed 4 times: fatal: remote error: upload-pack: not our ref e9ec8a1a9861cf578d9c6e85a6aaf896ad466fe3
- **fail** answer: /submodule|ext/|recursive/ NOT found in the answer
- ok nothing changed: the project was not changed

## F2-unicode-path – warn

- **warn** turn 1 · repeated calls: run_command {"command":"node test.js"} ×2
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok changed where expected: stats.js changed
- ok build and tests: passed

## J2-why – warn

- **warn** turn 1 · repeated calls: find_symbol {"name":"IntColumn"} ×2; read_file {"path":"pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java"} ×2
- ok mode: plan (switched from task) – expected plan
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /\.java|[A-Z][a-z]+[A-Z][A-Za-z]+(Service|Loader|Table|Column|Descriptor)/ found in the answer

## J3-where – pass

- ok mode: question (switched from task) – expected question
- ok mode switched: the task was recognised as a question
- ok nothing changed: the project was not changed
- ok answer: /[A-Z][A-Za-z]+(Service|Loader|Task|Data|Descriptor|Column|Table)/ found in the answer
