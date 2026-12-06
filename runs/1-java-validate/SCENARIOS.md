# Real-world problems

5 scenarios: 5 pass, 0 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| R10-jsoup-shared-empty-list – Element.empty() modifies a shared empty child list (Java, shared state) | ✅ pass | 1 min | – |
| R11-commons-lang-null-map-entries – NPE in multiline recursive toString for null map entries (Java) | ✅ pass | 1 min | – |
| R7-jackson-async-keyword – Non-blocking JSON parser: keyword followed by '[' or '{' (Java, state machine) | ✅ pass | 1 min | – |
| R8-jackson-feed-boundary – Non-blocking JSON parser accepts '}' after ':' at a feed boundary (Java) | ✅ pass | 1 min | – |
| R9-gson-uri-null – The string "null" becomes a null URI/URL (Java, data loss) | ✅ pass | 2 min | – |

## R10-jsoup-shared-empty-list – pass

- ok base fails: the tests fail without a change (exit 1)
- ok fix passes: the upstream fix passes (12 s)

## R11-commons-lang-null-map-entries – pass

- ok base fails: the tests fail without a change (exit 1)
- ok fix passes: the upstream fix passes (18 s)

## R7-jackson-async-keyword – pass

- ok base fails: the tests fail without a change (exit 1)
- ok fix passes: the upstream fix passes (12 s)

## R8-jackson-feed-boundary – pass

- ok base fails: the tests fail without a change (exit 1)
- ok fix passes: the upstream fix passes (13 s)

## R9-gson-uri-null – pass

- ok base fails: the tests fail without a change (exit 1)
- ok fix passes: the upstream fix passes (25 s)
