# Inventory – project rules (for agents)

- Language level **Java 8**: `var`, `List.of`, `Map.of`, records, switch expressions, text blocks and other Java 9+ features cannot be used.
  Compilation always uses `--release 8`; a Java 9+ API is a compile error.
- Money amounts are `BigDecimal` only; no money arithmetic with `double`/`float`. Rounding to the cent with `RoundingMode.HALF_UP`, scale 2.
- No external dependencies (no Maven/JUnit). Tests live under `src/test/java` and use the `com.example.test.Test` annotation and `com.example.test.Assert`;
  every class whose name ends with `Test` runs automatically.
- Build: `javac -d tools tools/Build.java && java -cp tools Build compile`
- Test: `javac -d tools tools/Build.java && java -cp tools Build test`
- Demo: `java -cp tools Build run` (reads data/products.csv)
- Error messages in English; exceptions are never swallowed.
- Public API changes (a new method, a signature) are documented with Javadoc.
