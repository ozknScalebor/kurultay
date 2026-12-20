# Scenarios

4 scenarios: 4 pass, 0 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| M1-quick-startup – Start-up checks: the quick test of every model | opencode | ✅ pass | 0 min | – |
| M2-quick-join – Quick test pressed twice while it runs: one test, one result | opencode | ✅ pass | 0 min | – |
| M4-full-stop – Full probe stopped after 20 s | opencode | ✅ pass | 0 min | – |
| M5-dead-endpoint – An endpoint that does not answer: the quick test says why in plain words | opencode | ✅ pass | 0 min | – |

## M1-quick-startup (opencode) – pass

- ok models (startup): glm-4.5-air: 160.3 tok/s · glm-5.3-flash: 159.1 tok/s
- ok time (startup): 6 s (limit 240 s)

## M2-quick-join (opencode) – pass

- ok one test for two presses: the second press got the same result

## M4-full-stop (opencode) – pass

- ok stop: stopped 0.0 s after Pause (limit 15 s)

## M5-dead-endpoint (opencode) – pass

- ok dead endpoint: unreachable: "Not connected – nothing answers at this address and port – is the server running, is the port right?"
- ok the others: the other models still measured
