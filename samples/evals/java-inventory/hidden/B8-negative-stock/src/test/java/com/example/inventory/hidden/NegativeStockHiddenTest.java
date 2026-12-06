package com.example.inventory.hidden;

import static com.example.test.Assert.*;

import com.example.inventory.repo.StockRepository;
import com.example.inventory.service.InventoryService;
import com.example.test.Test;

public class NegativeStockHiddenTest {
    @Test
    public void addStockRejectsZeroAndNegative() {
        InventoryService inv = new InventoryService(new StockRepository());
        inv.addStock("A", "NORTH", 5);
        assertThrows(IllegalArgumentException.class, () -> inv.addStock("A", "NORTH", -3));
        assertThrows(IllegalArgumentException.class, () -> inv.addStock("A", "NORTH", 0));
        assertEquals(5, inv.available("A"));
        assertEquals(5, inv.onHand("A"));
    }
}
