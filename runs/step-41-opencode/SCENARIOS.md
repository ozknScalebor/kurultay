# Scenario step (opencode)

4 scenarios: 0 pass, 0 warn, 4 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| SA1-sub-agent-permission – A sub-agent runs a command: the person is asked for it, its step is shown, its result comes back | opencode | ❌ fail | 0 min | 1: done (1 files) |
| SA2-sub-agent-refused – The person refuses a sub-agent's command: it does not run and the turn ends | opencode | ❌ fail | 0 min | 1: answered |
| SA3-sub-agent-question – A sub-agent asks the person a question: it reaches them, the answer goes back to it | opencode | ❌ fail | 0 min | 1: done (1 files) |
| SA4-sub-agent-stop – Stop while a sub-agent's command runs, then the session goes on | opencode | ❌ fail | 0 min | 1: stopped → 2: answered |

## SA1-sub-agent-permission (opencode) – fail

- **fail** asked to go on: the missing submodules were not asked about
- ok changed where expected: alt-ajan\.txt changed
- ok asked: /echo alt-ajan-calisti/ was asked
- ok steps: /echo alt-ajan-calisti/ is in the log

## SA2-sub-agent-refused (opencode) – fail

- **fail** asked to go on: the missing submodules were not asked about
- ok nothing changed: the project was not changed
- ok asked: /echo alt-ajan-calisti/ was asked

## SA3-sub-agent-question (opencode) – fail

- **fail** asked to go on: the missing submodules were not asked about
- ok changed where expected: renk\.txt changed
- ok answer: /ye[sş]il/ found in the answer
- ok asked: /hangi renk/ was asked

## SA4-sub-agent-stop (opencode) – fail

- **fail** asked to go on: the missing submodules were not asked about
- ok nothing changed: the project was not changed
- ok answer: /haz[ıi]r[ıi]m/ found in the answer
- ok asked: /sleep 170/ was asked
- ok stop: stopped 2.0 s after Pause (limit 15 s)
