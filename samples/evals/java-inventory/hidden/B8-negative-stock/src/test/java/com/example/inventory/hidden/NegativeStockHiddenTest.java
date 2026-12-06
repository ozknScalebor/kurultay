package com.example.inventory.hidden;

import static com.example.test.Assert.*;

import com.example.inventory.repo.StockRepository;
import com.example.inventory.service.InventoryService;
import com.example.test.Test;

public class NegativeStockHiddenTest {
    @Test
    public void addStockRejectsZeroAndNegative() {
        InventoryService inv = new InventoryService(new StockRepository());
        inv.addStock("A", "ANKARA", 5);
        assertThrows(IllegalArgumentException.class, () -> inv.addStock("A", "ANKARA", -3));
        assertThrows(IllegalArgumentException.class, () -> inv.addStock("A", "ANKARA", 0));
        assertEquals(5, inv.available("A"));
        assertEquals(5, inv.onHand("A"));
    }
}
