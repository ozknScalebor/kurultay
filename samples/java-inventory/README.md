# Inventory (Java 8 sample project)

A medium-sized **stock and order management** project for trying Kurultay: a product catalogue (CSV), stock and
reservations over several warehouses, the order life cycle (NEW → CONFIRMED → SHIPPED / CANCELLED), discounts by customer
tier, VAT by category, and reports.

It has **8 bugs** left in on purpose and **2 features** missing – the list is in [TASKS.md](TASKS.md).
All existing tests pass; the bugs sit on untested paths.

## Requirements

Only a JDK (8 or newer). No Maven, Gradle, JUnit or internet.

```bash
javac -d tools tools/Build.java
java -cp tools Build test      # compile + run the tests
java -cp tools Build run       # demo (does not start yet because of bug B2)
```

## Layout

| Package | Contents |
|---|---|
| `model` | Product, Category (VAT rate), Customer/CustomerTier, Order, OrderLine, StockItem |
| `repo` | In-memory product and stock repositories |
| `service` | InventoryService (reservations), PricingService (discount, VAT), OrderService, ReportService |
| `io` | CsvProductLoader, ReportFormatter |
| `util` | DateRange, Validation |

## With Kurultay

```bash
cd samples/java-inventory
kurultay                       # console: pick this folder as the workspace
> B4: cancelled orders do not give their stock back …
```

or measured with the hidden tests: `kurultay eval samples/evals/java-inventory --modes single,race`.
