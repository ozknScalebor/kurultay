# Scenarios

1 scenarios: 0 pass, 0 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | ❌ fail | 45 min | task: stopped |

## C1-change-broken-build – fail

- **fail** changed where expected: button NOT changed (changed: nothing)
- **warn** broken build told: the build did not fail here (nothing to tell)
- ok mode: task – expected task
- ok asked to go on: asked: 4 submodules of the project are not here and could not be fetched. Go on without them? – answered "Go on without them"
- ok missing code known: the work went on knowing the submodules are not here
- ok no repair of the environment: the agent did not try to fetch or link dependencies
