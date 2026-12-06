package com.example.inventory;

import static com.example.test.Assert.assertEquals;
import static com.example.test.Assert.assertFalse;
import static com.example.test.Assert.assertThrows;
import static com.example.test.Assert.assertTrue;

import com.example.inventory.util.DateRange;
import com.example.test.Test;
import java.time.LocalDate;

public class DateRangeTest {
    @Test
    public void monthRanges() {
        assertEquals(29, DateRange.ofMonth(2024, 2).days());
        assertEquals(LocalDate.of(2023, 2, 28), DateRange.ofMonth(2023, 2).getEnd());
    }

    @Test
    public void containsStartAndMiddle() {
        DateRange r = new DateRange(LocalDate.of(2024, 1, 10), LocalDate.of(2024, 1, 20));
        assertTrue(r.contains(LocalDate.of(2024, 1, 10)), "start included");
        assertTrue(r.contains(LocalDate.of(2024, 1, 15)), "middle");
        assertFalse(r.contains(LocalDate.of(2024, 1, 9)), "before");
        assertFalse(r.contains(LocalDate.of(2024, 1, 21)), "after");
        assertThrows(IllegalArgumentException.class, () -> new DateRange(LocalDate.of(2024, 1, 2), LocalDate.of(2024, 1, 1)));
    }
}
