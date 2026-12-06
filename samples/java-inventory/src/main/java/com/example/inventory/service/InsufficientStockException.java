package com.example.inventory.service;

public class InsufficientStockException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    public InsufficientStockException(String sku, int requested, int available) {
        super("Insufficient stock: " + sku + " requested=" + requested + " available=" + available);
    }
}
