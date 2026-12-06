package com.example.inventory.model;

import java.math.BigDecimal;

/** Product category with its VAT rate. */
public enum Category {
    ELECTRONICS("0.20"),
    FOOD("0.10"),
    STATIONERY("0.20"),
    CLOTHING("0.10");

    private final BigDecimal taxRate;

    Category(String taxRate) {
        this.taxRate = new BigDecimal(taxRate);
    }

    public BigDecimal getTaxRate() {
        return taxRate;
    }

    /** Case-insensitive lookup by name ("Food", " stationery "). */
    public static Category parse(String text) {
        // Locale.ROOT: the same result whatever the default locale is
        String t = text.trim().toUpperCase(java.util.Locale.ROOT);
        for (Category c : values()) {
            if (c.name().equals(t)) return c;
        }
        throw new IllegalArgumentException("Unknown category: " + text);
    }
}
