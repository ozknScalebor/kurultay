package com.example.inventory;

import static com.example.test.Assert.assertEquals;
import static com.example.test.Assert.assertThrows;

import com.example.inventory.model.Category;
import com.example.inventory.model.OrderLine;
import com.example.inventory.model.Product;
import com.example.test.Test;
import java.math.BigDecimal;

public class ModelTest {
    @Test
    public void categoryParsesTurkishSpellings() {
        assertEquals(Category.FOOD, Category.parse("Food"));
        assertEquals(Category.STATIONERY, Category.parse(" stationery "));
        assertEquals(Category.CLOTHING, Category.parse("CLOTHING"));
        assertEquals(Category.ELECTRONICS, Category.parse("electronics"));
        assertThrows(IllegalArgumentException.class, () -> Category.parse("furniture"));
    }

    @Test
    public void productValidatesItsFields() {
        assertThrows(IllegalArgumentException.class, () -> new Product(" ", "x", Category.FOOD, BigDecimal.ONE));
        assertThrows(IllegalArgumentException.class, () -> new Product("A", "x", Category.FOOD, new BigDecimal("-1")));
        assertThrows(IllegalArgumentException.class, () -> new Product("A", "x", null, BigDecimal.ONE));
        assertEquals(new Product("A", "x", Category.FOOD, BigDecimal.ONE), new Product("A", "y", Category.CLOTHING, BigDecimal.TEN));
    }

    @Test
    public void orderLineTotals() {
        OrderLine l = new OrderLine(new Product("A", "x", Category.FOOD, new BigDecimal("2.25")), 4);
        assertEquals(new BigDecimal("9.00"), l.lineTotal());
        assertThrows(IllegalArgumentException.class, () -> new OrderLine(new Product("A", "x", Category.FOOD, BigDecimal.ONE), 0));
    }
}
