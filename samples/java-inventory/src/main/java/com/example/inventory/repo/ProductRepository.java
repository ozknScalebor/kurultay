package com.example.inventory.repo;

import com.example.inventory.model.Category;
import com.example.inventory.model.Product;
import java.util.List;
import java.util.Optional;

public interface ProductRepository {
    void save(Product product);

    Optional<Product> findBySku(String sku);

    List<Product> findAll();

    List<Product> findByCategory(Category category);
}
