package com.example.inventory;

import static com.example.test.Assert.assertEquals;
import static com.example.test.Assert.assertThrows;

import com.example.inventory.model.StockItem;
import com.example.inventory.repo.StockRepository;
import com.example.inventory.service.InsufficientStockException;
import com.example.inventory.service.InventoryService;
import com.example.test.Test;
import java.util.List;

public class InventoryServiceTest {
    private final StockRepository repo = new StockRepository();
    private final InventoryService inv = new InventoryService(repo);

    @Test
    public void availableSumsWarehouses() {
        inv.addStock("A", "SOUTH", 4);
        inv.addStock("A", "NORTH", 3);
        inv.addStock("A", "NORTH", 2);
        assertEquals(9, inv.available("A"));
        assertEquals(0, inv.available("NONE"));
    }

    @Test
    public void reservesFromWarehousesInNameOrder() {
        inv.addStock("A", "SOUTH", 4);
        inv.addStock("A", "NORTH", 3);
        inv.reserve("A", 5);
        List<StockItem> items = repo.findBySku("A");
        assertEquals("NORTH", items.get(0).getWarehouse());
        assertEquals(3, items.get(0).getReserved());
        assertEquals(2, items.get(1).getReserved());
        assertEquals(2, inv.available("A"));
    }

    @Test
    public void refusesToReserveMoreThanAvailable() {
        inv.addStock("A", "NORTH", 3);
        InsufficientStockException e = assertThrows(InsufficientStockException.class, () -> inv.reserve("A", 4));
        assertEquals("Insufficient stock: A requested=4 available=3", e.getMessage());
        assertEquals(3, inv.available("A"));
    }

    @Test
    public void releaseAndShip() {
        inv.addStock("A", "NORTH", 3);
        inv.addStock("A", "SOUTH", 3);
        inv.reserve("A", 5);
        inv.release("A", 2);
        assertEquals(3, inv.available("A"));
        inv.ship("A", 3);
        assertEquals(3, inv.onHand("A"));
        assertEquals(3, inv.available("A"));
        assertThrows(IllegalStateException.class, () -> inv.release("A", 1));
    }
}
