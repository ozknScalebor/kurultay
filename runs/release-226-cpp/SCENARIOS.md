# Scenarios

1 scenarios: 1 pass, 0 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | ✅ pass | 18 min | task: dry-run (2 files) |

## C1-change-broken-build – pass

- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok changed where expected: button changed
- ok asked to go on: asked: 4 submodules of the project are not here and could not be fetched. Go on without them? – answered "Go on without them"
- ok missing code known: the work went on knowing the submodules are not here
- ok broken build told: the agent was told early
- ok no repair of the environment: the agent did not try to fetch or link dependencies
