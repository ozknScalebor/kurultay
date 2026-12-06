package com.example.inventory.hidden;

import static com.example.test.Assert.*;

import com.example.inventory.Fixtures;
import com.example.inventory.model.Order;
import com.example.test.Test;

public class CouponHiddenTest {
    @Test
    public void summer15TakesFifteenPercentAfterTierDiscount() {
        Fixtures f = new Fixtures();
        f.inventory.addStock("EL-100", "NORTH", 10);
        Order o = f.orders.create(Fixtures.STANDARD, Fixtures.qty("EL-100", 2));
        f.orders.applyCoupon(o.getId(), "summer15");
        assertEquals("SUMMER15", o.getCouponCode());
        assertMoney("30.00", f.pricing.discount(o));
        assertMoney("34.00", f.pricing.tax(o));
        assertMoney("204.00", f.pricing.total(o));
    }

    @Test
    public void couponRules() {
        Fixtures f = new Fixtures();
        f.inventory.addStock("KR-200", "NORTH", 10);
        Order o = f.orders.create(Fixtures.STANDARD, Fixtures.qty("KR-200", 2));
        assertEquals(null, o.getCouponCode());
        assertThrows(IllegalArgumentException.class, () -> f.orders.applyCoupon(o.getId(), "BEDAVA"));
        f.orders.applyCoupon(o.getId(), "SUMMER15");
        assertThrows(IllegalStateException.class, () -> f.orders.applyCoupon(o.getId(), "SUMMER15"));
        Order c = f.orders.create(Fixtures.STANDARD, Fixtures.qty("KR-200", 1));
        f.orders.cancel(c.getId());
        assertThrows(IllegalStateException.class, () -> f.orders.applyCoupon(c.getId(), "SUMMER15"));
    }
}
