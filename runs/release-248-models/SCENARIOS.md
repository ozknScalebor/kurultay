# Scenarios

4 scenarios: 4 pass, 0 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| M1-quick-startup – Start-up checks: the quick test of every model | ✅ pass | 1 min | – |
| M2-quick-join – Quick test pressed twice while it runs: one test, one result | ✅ pass | 0 min | – |
| M4-full-stop – Full probe stopped after 20 s | ✅ pass | 0 min | – |
| M5-dead-endpoint – An endpoint that does not answer: the quick test says why in plain words | ✅ pass | 2 min | – |

## M1-quick-startup – pass

- ok models (startup): glm-4.5-air: 97.3 tok/s · mistralai/mistral-large-4-1t-a52b: 32.4 tok/s · nvidia/nemotron-3.5-lightning-30b-a3b: 144.1 tok/s
- ok time (startup): 45 s (limit 240 s)

## M2-quick-join – pass

- ok one test for two presses: the second press got the same result

## M4-full-stop – pass

- ok stop: stopped 0.0 s after Pause (limit 15 s)

## M5-dead-endpoint – pass

- ok dead endpoint: unreachable: "Not connected – nothing answers at this address and port – is the server running, is the port right?"
- ok the others: the other models still measured
