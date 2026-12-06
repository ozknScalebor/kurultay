package com.example.inventory.model;

import java.math.BigDecimal;

public final class OrderLine {
    private final Product product;
    private final int quantity;

    public OrderLine(Product product, int quantity) {
        if (product == null) throw new IllegalArgumentException("product cannot be empty");
        if (quantity <= 0) throw new IllegalArgumentException("quantity must be positive: " + quantity);
        this.product = product;
        this.quantity = quantity;
    }

    public Product getProduct() {
        return product;
    }

    public int getQuantity() {
        return quantity;
    }

    public BigDecimal lineTotal() {
        return product.getUnitPrice().multiply(BigDecimal.valueOf(quantity));
    }
}
