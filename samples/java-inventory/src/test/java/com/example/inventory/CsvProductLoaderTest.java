package com.example.inventory;

import static com.example.test.Assert.assertEquals;
import static com.example.test.Assert.assertMoney;
import static com.example.test.Assert.assertThrows;
import static com.example.test.Assert.assertTrue;

import com.example.inventory.io.CsvProductLoader;
import com.example.inventory.model.Category;
import com.example.inventory.model.Product;
import com.example.test.Test;
import java.io.IOException;
import java.io.StringReader;
import java.util.List;

public class CsvProductLoaderTest {
    @Test
    public void readsSimpleLines() throws Exception {
        List<Product> p = new CsvProductLoader().load(new StringReader("sku,name,category,price\nEL-1,Mouse,Electronics,199.90\n\n# comment\nGD-2,Tea,Food, 45\n"));
        assertEquals(2, p.size());
        assertEquals("Mouse", p.get(0).getName());
        assertEquals(Category.FOOD, p.get(1).getCategory());
        assertMoney("45", p.get(1).getUnitPrice());
    }

    @Test
    public void reportsBadLines() {
        IOException e = assertThrows(IOException.class, () -> new CsvProductLoader().load(new StringReader("header\nEL-1,Mouse,Electronics\n")));
        assertTrue(e.getMessage().startsWith("Line 2: expected 4 fields"), e.getMessage());
        assertThrows(IOException.class, () -> new CsvProductLoader().load(new StringReader("header\nEL-1,Mouse,Furniture,10\n")));
        assertThrows(IOException.class, () -> new CsvProductLoader().load(new StringReader("header\nEL-1,Mouse,Food,on\n")));
    }
}
