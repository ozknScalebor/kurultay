package com.example.inventory.service;

import com.example.inventory.model.Order;
import com.example.inventory.model.OrderLine;
import java.math.BigDecimal;
import java.math.RoundingMode;

/**
 * Prices are BigDecimal with 2 decimals, rounded HALF_UP (to the cent).
 * total = subtotal - tier discount + VAT, VAT per line on the discounted amount.
 */
public class PricingService {
    public static final int SCALE = 2;

    public BigDecimal subtotal(Order order) {
        BigDecimal sum = BigDecimal.ZERO;
        for (OrderLine l : order.getLines()) sum = sum.add(l.lineTotal());
        return sum.setScale(SCALE, RoundingMode.HALF_UP);
    }

    /** Loyalty discount: the customer's tier percentage of the subtotal. */
    public BigDecimal discount(Order order) {
        int percent = order.getCustomer().getTier().getDiscountPercent();
        BigDecimal rate = BigDecimal.valueOf(percent / 100);
        BigDecimal tier = subtotal(order).multiply(rate).setScale(SCALE, RoundingMode.HALF_UP);
        Integer coupon = order.getCouponCode() == null ? null : COUPONS.get(order.getCouponCode());
        if (coupon == null) return tier;
        BigDecimal rest = subtotal(order).subtract(tier);
        return tier.add(rest.multiply(BigDecimal.valueOf(coupon).movePointLeft(2)).setScale(SCALE, RoundingMode.HALF_UP));
    }

    /** Known coupon codes and their percentage. */
    public static final java.util.Map<String, Integer> COUPONS = java.util.Collections.singletonMap("SUMMER15", 15);

    /** Share of the discount that belongs to the order (0..1). */
    protected BigDecimal discountFactor(Order order) {
        BigDecimal subtotal = subtotal(order);
        if (subtotal.signum() == 0) return BigDecimal.ONE;
        return BigDecimal.ONE.subtract(discount(order).divide(subtotal, 10, RoundingMode.HALF_UP));
    }

    /** VAT of one line after the order-level discount. */
    public BigDecimal lineTax(Order order, OrderLine line) {
        BigDecimal base = line.lineTotal().multiply(discountFactor(order));
        double tax = base.doubleValue() * line.getProduct().getCategory().getTaxRate().doubleValue();
        return BigDecimal.valueOf(tax).setScale(SCALE, RoundingMode.DOWN);
    }

    public BigDecimal tax(Order order) {
        BigDecimal sum = BigDecimal.ZERO;
        for (OrderLine l : order.getLines()) sum = sum.add(lineTax(order, l));
        return sum;
    }

    public BigDecimal total(Order order) {
        return subtotal(order).subtract(discount(order)).add(tax(order)).setScale(SCALE, RoundingMode.HALF_UP);
    }
}
