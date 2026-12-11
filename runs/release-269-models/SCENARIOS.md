# Scenarios

4 scenarios: 4 pass, 0 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| M1-quick-startup – Start-up checks: the quick test of every model | ✅ pass | 1 min | – |
| M2-quick-join – Quick test pressed twice while it runs: one test, one result | ✅ pass | 2 min | – |
| M4-full-stop – Full probe stopped after 20 s | ✅ pass | 0 min | – |
| M5-dead-endpoint – An endpoint that does not answer: the quick test says why in plain words | ✅ pass | 1 min | – |

## M1-quick-startup – pass

- ok models (startup): moonshotai/kimi-k3.1-pro: 49.2 tok/s · minimaxai/minimax-m3.1-flash: 101.7 tok/s · nvidia/nemotron-3.5-lightning-30b-a3b: 110.7 tok/s
- ok time (startup): 42 s (limit 240 s)

## M2-quick-join – pass

- ok one test for two presses: the second press got the same result

## M4-full-stop – pass

- ok stop: stopped 0.0 s after Pause (limit 15 s)

## M5-dead-endpoint – pass

- ok dead endpoint: unreachable: "Not connected – nothing answers at this address and port – is the server running, is the port right?"
- ok the others: the other models still measured
