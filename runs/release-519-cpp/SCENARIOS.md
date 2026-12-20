# Scenarios

3 scenarios: 3 pass, 0 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | opencode | ✅ pass | 1 min | 1: done (2 files) |
| C2-why-build – Why does the build fail? | opencode | ✅ pass | 1 min | 1: answered |
| C3-how – How does something work | opencode | ✅ pass | 0 min | 1: answered |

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
