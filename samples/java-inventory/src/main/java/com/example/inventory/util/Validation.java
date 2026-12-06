package com.example.inventory.util;

public final class Validation {
    private Validation() {
    }

    public static String requireNonBlank(String value, String field) {
        if (value == null || value.trim().isEmpty()) throw new IllegalArgumentException(field + " cannot be empty");
        return value.trim();
    }

    public static int requirePositive(int value, String field) {
        if (value <= 0) throw new IllegalArgumentException(field + " must be positive: " + value);
        return value;
    }
}
