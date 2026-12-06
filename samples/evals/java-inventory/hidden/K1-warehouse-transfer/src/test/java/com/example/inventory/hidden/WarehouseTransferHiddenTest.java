package com.example.inventory.hidden;

import static com.example.test.Assert.*;

import com.example.inventory.Fixtures;
import com.example.inventory.service.InsufficientStockException;
import com.example.test.Test;

public class WarehouseTransferHiddenTest {
    @Test
    public void movesUnitsBetweenWarehouses() {
        Fixtures f = new Fixtures();
        f.inventory.addStock("KR-200", "NORTH", 10);
        f.inventory.transfer("KR-200", "NORTH", "SOUTH", 4);
        assertEquals(6, f.inventory.onHand("KR-200", "NORTH"));
        assertEquals(4, f.inventory.onHand("KR-200", "SOUTH"));
        assertEquals(4, f.inventory.available("KR-200", "SOUTH"));
        assertEquals(10, f.inventory.onHand("KR-200"));
        assertEquals(10, f.inventory.available("KR-200"));
    }

    @Test
    public void reservedUnitsStayWhereTheyAre() {
        Fixtures f = new Fixtures();
        f.inventory.addStock("KR-200", "NORTH", 10);
        f.inventory.addStock("KR-200", "SOUTH", 2);
        f.orders.create(Fixtures.STANDARD, Fixtures.qty("KR-200", 7)); // WEST first (name order): 7 reserved there
        assertEquals(3, f.inventory.available("KR-200", "NORTH"));
        assertThrows(InsufficientStockException.class, () -> f.inventory.transfer("KR-200", "NORTH", "SOUTH", 4));
        assertEquals(10, f.inventory.onHand("KR-200", "NORTH"));
        assertEquals(2, f.inventory.onHand("KR-200", "SOUTH"));
        f.inventory.transfer("KR-200", "NORTH", "SOUTH", 3);
        assertEquals(7, f.inventory.onHand("KR-200", "NORTH"));
        assertEquals(0, f.inventory.available("KR-200", "NORTH"));
        assertEquals(5, f.inventory.onHand("KR-200", "SOUTH"));
        assertEquals(5, f.inventory.available("KR-200"));
    }

    @Test
    public void createsTheTargetWarehouse() {
        Fixtures f = new Fixtures();
        f.inventory.addStock("EL-100", "NORTH", 5);
        assertEquals(0, f.inventory.onHand("EL-100", "BURSA"));
        f.inventory.transfer("EL-100", "NORTH", "BURSA", 2);
        assertEquals(2, f.inventory.onHand("EL-100", "BURSA"));
        assertEquals(3, f.inventory.available("EL-100", "NORTH"));
    }

    @Test
    public void rejectsInvalidTransfers() {
        Fixtures f = new Fixtures();
        f.inventory.addStock("KR-200", "NORTH", 10);
        assertThrows(IllegalArgumentException.class, () -> f.inventory.transfer("KR-200", "NORTH", "NORTH", 1));
        assertThrows(IllegalArgumentException.class, () -> f.inventory.transfer("KR-200", "NORTH", "SOUTH", 0));
        assertThrows(IllegalArgumentException.class, () -> f.inventory.transfer("KR-200", "NORTH", "SOUTH", -2));
        assertThrows(IllegalArgumentException.class, () -> f.inventory.transfer("KR-200", " ", "SOUTH", 1));
        assertThrows(IllegalArgumentException.class, () -> f.inventory.transfer("KR-200", "NORTH", "", 1));
        assertThrows(InsufficientStockException.class, () -> f.inventory.transfer("KR-200", "NORTH", "SOUTH", 11));
        assertThrows(InsufficientStockException.class, () -> f.inventory.transfer("KR-200", "BURSA", "SOUTH", 1));
        assertThrows(InsufficientStockException.class, () -> f.inventory.transfer("NONE-1", "NORTH", "SOUTH", 1));
        assertEquals(10, f.inventory.onHand("KR-200", "NORTH"));
        assertEquals(0, f.inventory.onHand("KR-200", "SOUTH"));
        assertEquals(10, f.inventory.onHand("KR-200"));
    }
}
