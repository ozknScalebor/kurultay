# Scenarios

3 scenarios: 0 pass, 0 warn, 3 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | ❌ fail | 1 min | – |
| C2-why-build – Why does the build fail? (sent as a task) | ❌ fail | 1 min | – |
| C3-how – How does something work (Ask) | ❌ fail | 1 min | – |

## C1-change-broken-build – fail

- **fail** run: Error: git fetch https://github.com/wjakob/nanogui failed 4 times: fatal: remote error: upload-pack: not our ref e9ec8a1a9861cf578d9c6e85a6aaf896ad466fe3
- **fail** changed where expected: button NOT changed (changed: nothing)
- **warn** broken build told: the build did not fail here (nothing to tell)
- ok no repair of the environment: the agent did not try to fetch or link dependencies

## C2-why-build – fail

- **fail** run: Error: git fetch https://github.com/wjakob/nanogui failed 4 times: fatal: remote error: upload-pack: not our ref e9ec8a1a9861cf578d9c6e85a6aaf896ad466fe3
- **fail** answer: /submodule|ext/|recursive/ NOT found in the answer
- ok nothing changed: the project was not changed

## C3-how – fail

- **fail** run: Error: git fetch https://github.com/wjakob/nanogui failed 4 times: fatal: remote error: upload-pack: not our ref e9ec8a1a9861cf578d9c6e85a6aaf896ad466fe3
- **fail** answer: /draw|nvg/ NOT found in the answer
