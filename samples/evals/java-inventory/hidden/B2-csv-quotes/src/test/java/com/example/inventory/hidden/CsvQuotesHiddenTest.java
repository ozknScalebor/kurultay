package com.example.inventory.hidden;

import static com.example.test.Assert.*;

import com.example.inventory.io.CsvProductLoader;
import com.example.inventory.model.Product;
import com.example.test.Test;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.Reader;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.util.List;

public class CsvQuotesHiddenTest {
    @Test
    public void quotedFieldsWithCommasAndQuotes() throws Exception {
        List<Product> p = new CsvProductLoader().load(new StringReader("sku,name,category,price\nKR-200,\"Notebook, A4 squared\",Stationery,42.50\nGD-301,\"Tea \"\"Earl Grey\"\" 1kg\",Food,215.00\nEL-1,Mouse,Electronics,\"10.50\"\n"));
        assertEquals(3, p.size());
        assertEquals("Notebook, A4 squared", p.get(0).getName());
        assertEquals("Tea \"Earl Grey\" 1kg", p.get(1).getName());
        assertMoney("10.50", p.get(2).getUnitPrice());
    }

    @Test
    public void sampleDataLoads() throws Exception {
        try (Reader r = new InputStreamReader(new FileInputStream("data/products.csv"), StandardCharsets.UTF_8)) {
            assertEquals(7, new CsvProductLoader().load(r).size());
        }
    }

    @Test
    public void unterminatedQuoteIsAnError() {
        assertThrows(IOException.class, () -> new CsvProductLoader().load(new StringReader("h\nA,\"open quote,Food,1\n")));
    }
}
