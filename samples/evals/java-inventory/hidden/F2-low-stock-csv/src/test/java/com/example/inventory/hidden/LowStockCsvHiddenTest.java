package com.example.inventory.hidden;

import static com.example.test.Assert.*;

import com.example.inventory.io.ReportFormatter;
import com.example.inventory.service.StockLevel;
import com.example.test.Test;
import java.util.ArrayList;
import java.util.Arrays;

public class LowStockCsvHiddenTest {
    @Test
    public void lowStockCsv() {
        String csv = new ReportFormatter().lowStockCsv(Arrays.asList(new StockLevel("KR-200", "Notebook, A4", 2), new StockLevel("GD-301", "Tea \"Earl Grey\"", 0), new StockLevel("EL-1", "Mouse", 7)));
        assertEquals("sku,name,available\nKR-200,\"Notebook, A4\",2\nGD-301,\"Tea \"\"Earl Grey\"\"\",0\nEL-1,Mouse,7\n", csv);
        assertEquals("sku,name,available\n", new ReportFormatter().lowStockCsv(new ArrayList<StockLevel>()));
    }
}
