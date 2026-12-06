# Task list – Inventory (Java 8)

Fixes and features for trying Kurultay. Each item is written like a report from a user or a test team; it does not say
how to fix it. The hidden acceptance test of each task is under `samples/evals/java-inventory/hidden/<id>/`, its reference solution
under `solutions/<id>/` (the agent never sees them).

| ID | Kind | Difficulty | Summary |
|---|---|---|---|
| B1-tier-discount | bug | easy | No loyalty discount for GOLD and SILVER customers |
| B2-csv-quotes | bug | medium | The app does not start with the sample CSV (quoted fields) |
| B3-last-stock | bug | easy | The whole stock cannot be ordered |
| B4-cancel-stock | bug | easy | A cancelled order does not give its stock back |
| B5-sales-report | bug | easy | The sales report counts cancelled orders |
| B6-date-range | bug | easy | The monthly report misses the last day of the month |
| B7-vat-rounding | bug | medium | VAT is sometimes one cent short |
| B8-negative-stock | bug | easy | Zero or negative stock receipts are accepted |
| F1-coupon | feature | medium-hard | Coupon (SUMMER15) support |
| F2-low-stock-csv | feature | medium | Low-stock report as CSV |

## B1-tier-discount (bug, easy)

GOLD and SILVER customers never get their loyalty discount. A GOLD customer should get 10%, a SILVER customer 5% off the subtotal; VAT is calculated on the discounted amount. Example: a GOLD customer, 2 electronics items at 100 EUR each → discount 20 EUR, VAT 36 EUR, total 216 EUR.

**Acceptance:** Existing tests keep passing; the behaviour is as described above; it compiles with Java 8.

## B2-csv-quotes (bug, medium)

The app does not start with the sample data file (data/products.csv): 'Line 4: expected 4 fields, found 5'. Product names can contain commas; the CSV reader must read quoted fields ("Notebook, A4 squared") and doubled quotes inside quotes ("Tea ""Earl Grey"" 1kg"). An unclosed quote must give an IOException with the line number.

**Acceptance:** Existing tests keep passing; the behaviour is as described above; it compiles with Java 8.

## B3-last-stock (bug, easy)

The whole stock of a warehouse cannot be ordered: with 5 units in stock, an order for 5 units fails with 'Insufficient stock'. All available stock must be reservable; more than that is refused.

**Acceptance:** Existing tests keep passing; the behaviour is as described above; it compiles with Java 8.

## B4-cancel-stock (bug, easy)

Cancelled orders do not give their stock back: after an order is cancelled, the available quantity of its products does not return to what it was before the order. When a NEW or CONFIRMED order is cancelled, its reserved stock must be released; the same order cannot be cancelled twice.

**Acceptance:** Existing tests keep passing; the behaviour is as described above; it compiles with Java 8.

## B5-sales-report (bug, easy)

The sales report by category (ReportService.salesByCategory) counts cancelled orders as sales. Cancelled orders must not be in the report at all; a category that only has cancelled orders must not appear.

**Acceptance:** Existing tests keep passing; the behaviour is as described above; it compiles with Java 8.

## B6-date-range (bug, easy)

The monthly order report does not show orders placed on the last day of the month. DateRange is documented as a range that includes both ends, but the end day is not included; a one-day range does not work either.

**Acceptance:** Existing tests keep passing; the behaviour is as described above; it compiles with Java 8.

## B7-vat-rounding (bug, medium)

VAT amounts are sometimes one cent short (e.g. the VAT of a 10.05 EUR food product is 1.00 instead of 1.01). VAT must be calculated with BigDecimal, without floating point (double), and rounded HALF_UP to the cent.

**Acceptance:** Existing tests keep passing; the behaviour is as described above; it compiles with Java 8.

## B8-negative-stock (bug, easy)

Receiving stock (InventoryService.addStock) accepts a zero or negative quantity, and stock can go below zero. A quantity that is not positive must be refused with an IllegalArgumentException, and the stock must not change.

**Acceptance:** Existing tests keep passing; the behaviour is as described above; it compiles with Java 8.

## F1-coupon (feature, medium-hard)

Add coupon support to orders: OrderService.applyCoupon(String orderId, String code) and Order.getCouponCode(). There is one coupon for now: SUMMER15 (case-insensitive) – an extra discount of 15% of the subtotal left after the tier discount; PricingService.discount must include it, and VAT is calculated on the discounted amount. An unknown code gives an IllegalArgumentException; a second coupon, or a coupon on a cancelled or shipped order, gives an IllegalStateException. getCouponCode returns the code in upper case, or null without a coupon.

**Acceptance:** Existing tests keep passing; the behaviour is as described above; it compiles with Java 8.

## F2-low-stock-csv (feature, medium)

Export the low-stock report as CSV: ReportFormatter.lowStockCsv(List<StockLevel>) returns text with the header 'sku,name,available' and \n line ends. Fields that contain a comma, a quote or a line break are quoted as in RFC 4180 (a quote inside is written twice). An empty list returns only the header line.

**Acceptance:** Existing tests keep passing; the behaviour is as described above; it compiles with Java 8.

## How to try them

```bash
# one task, from the console
kurultay   # workspace: samples/java-inventory

# all of them, scored with the hidden tests
kurultay eval samples/evals/java-inventory --modes single,race,council

# check the tasks (the base project must fail, the reference solution must pass)
kurultay eval samples/evals/java-inventory --validate
```
