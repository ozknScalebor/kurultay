# Real-world problems

5 scenarios: 5 pass, 0 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R1-cjson-merge-patch-uaf – Use-after-free in JSON merge patch (C, AddressSanitizer) | ✅ pass | 0 min | – |
| R2-fmt-long-double-precision – Wrong digits for long double values just below a power of 10 (C++, Dragon4) | ✅ pass | 1 min | – |
| R3-spdlog-hourly-rotation – Hourly log rotation follows the wall clock, not the message time (C++) | ✅ pass | 4 min | – |
| R4-cli11-locale – Option values depend on the global C++ locale (decimal comma) | ✅ pass | 4 min | – |
| R6-yaml-cpp-large-map – Loading a map with 200 000 keys takes minutes (C++, complexity, ABI) | ✅ pass | 4 min | – |

## R1-cjson-merge-patch-uaf – pass

- ok base fails: the tests fail without a change (exit 8)
- ok fix passes: the upstream fix passes (10 s)

## R2-fmt-long-double-precision – pass

- ok base fails: the tests fail without a change (exit 1)
- ok fix passes: the upstream fix passes (29 s)

## R3-spdlog-hourly-rotation – pass

- ok base fails: the tests fail without a change (exit 8)
- ok fix passes: the upstream fix passes (123 s)

## R4-cli11-locale – pass

- ok base fails: the tests fail without a change (exit 8)
- ok fix passes: the upstream fix passes (128 s)

## R6-yaml-cpp-large-map – pass

- ok base fails: the tests fail without a change (exit 124)
- ok fix passes: the upstream fix passes (65 s)
