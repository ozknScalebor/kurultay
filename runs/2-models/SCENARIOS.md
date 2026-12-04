# Scenarios

5 scenarios: 4 pass, 0 warn, 1 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| M1-quick-startup – Start-up checks: the quick test of every model | ✅ pass | 2 min | – |
| M2-quick-join – Quick test pressed twice while it runs: one test, one result | ✅ pass | 1 min | – |
| M3-full – Full probe of every model | ✅ pass | 7 min | – |
| M4-full-stop – Full probe stopped after 20 s | ✅ pass | 0 min | – |
| M5-dead-endpoint – An endpoint that does not answer: the quick test says why in plain words | ❌ fail | 1 min | – |

## M1-quick-startup – pass

- ok models (startup): glm-5.3-flash: 103.2 tok/s · moonshotai/kimi-k3.1-pro: 41.6 tok/s · nvidia/nemotron-3.5-lightning-30b-a3b: 184.6 tok/s
- ok time (startup): 120 s (limit 240 s)

## M2-quick-join – pass

- ok one test for two presses: the second press got the same result

## M3-full – pass

- ok models (full): glm-5.3-flash: 108.4 tok/s · moonshotai/kimi-k3.1-pro: 20.8 tok/s · nvidia/nemotron-3.5-lightning-30b-a3b: 83.3 tok/s
- ok time (full): 430 s (limit 1500 s)

## M4-full-stop – pass

- ok stop: stopped 0.0 s after Pause (limit 15 s)

## M5-dead-endpoint – fail

- **fail** the others: the other models still measured
- ok dead endpoint: unreachable: "Not connected – nothing answers at this address and port – is the server running, is the port right?"
