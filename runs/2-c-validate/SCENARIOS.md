# Real-world problems

3 scenarios: 3 pass, 0 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R1-cjson-merge-patch-uaf – Use-after-free in JSON merge patch (C, AddressSanitizer) | ✅ pass | 0 min | – |
| R14-libuv-udp-batch-send – UDP batch send skips datagrams (C, networking) | ✅ pass | 1 min | – |
| R15-libuv-fork-threadpool – Forked child crashes at exit joining the parent's threads (C, fork + threads) | ✅ pass | 1 min | – |

## R1-cjson-merge-patch-uaf – pass

- ok base fails: the tests fail without a change (exit 8)
- ok fix passes: the upstream fix passes (13 s)

## R14-libuv-udp-batch-send – pass

- ok base fails: the tests fail without a change (exit 134)
- ok fix passes: the upstream fix passes (15 s)

## R15-libuv-fork-threadpool – pass

- ok base fails: the tests fail without a change (exit 255)
- ok fix passes: the upstream fix passes (15 s)
