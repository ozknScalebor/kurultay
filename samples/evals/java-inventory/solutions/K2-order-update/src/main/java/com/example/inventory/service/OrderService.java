package com.example.inventory.service;

import com.example.inventory.model.Customer;
import com.example.inventory.model.Order;
import com.example.inventory.model.OrderLine;
import com.example.inventory.model.OrderStatus;
import com.example.inventory.model.Product;
import com.example.inventory.repo.ProductRepository;
import java.time.Clock;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Order life cycle: NEW → CONFIRMED → SHIPPED, or NEW/CONFIRMED → CANCELLED. */
public class OrderService {
    private final ProductRepository products;
    private final InventoryService inventory;
    private final Clock clock;
    private final Map<String, Order> orders = new LinkedHashMap<String, Order>();
    private int sequence;

    public OrderService(ProductRepository products, InventoryService inventory, Clock clock) {
        this.products = products;
        this.inventory = inventory;
        this.clock = clock;
    }

    /** Creates the order and reserves its stock. If any line cannot be reserved nothing is reserved. */
    public Order create(Customer customer, Map<String, Integer> quantities) {
        if (quantities == null || quantities.isEmpty()) throw new IllegalArgumentException("empty order");
        List<OrderLine> lines = new ArrayList<OrderLine>();
        for (Map.Entry<String, Integer> e : quantities.entrySet()) {
            Product p = products.findBySku(e.getKey()).orElseThrow(() -> new IllegalArgumentException("No such product: " + e.getKey()));
            lines.add(new OrderLine(p, e.getValue()));
        }
        List<OrderLine> reserved = new ArrayList<OrderLine>();
        try {
            for (OrderLine l : lines) {
                inventory.reserve(l.getProduct().getSku(), l.getQuantity());
                reserved.add(l);
            }
        } catch (RuntimeException ex) {
            for (OrderLine l : reserved) inventory.release(l.getProduct().getSku(), l.getQuantity());
            throw ex;
        }
        String id = String.format("S%05d", ++sequence);
        Order order = new Order(id, customer, lines, LocalDate.now(clock));
        orders.put(id, order);
        return order;
    }

    public Order get(String id) {
        Order o = orders.get(id);
        if (o == null) throw new IllegalArgumentException("No such order: " + id);
        return o;
    }

    public List<Order> all() {
        return new ArrayList<Order>(orders.values());
    }

    public void confirm(String id) {
        Order o = get(id);
        requireStatus(o, OrderStatus.NEW);
        o.setStatus(OrderStatus.CONFIRMED);
    }

    public void ship(String id) {
        Order o = get(id);
        requireStatus(o, OrderStatus.CONFIRMED);
        for (OrderLine l : o.getLines()) inventory.ship(l.getProduct().getSku(), l.getQuantity());
        o.setStatus(OrderStatus.SHIPPED);
    }

    /**
     * Changes the quantity of one product in a NEW or CONFIRMED order: more units are reserved
     * (all or nothing), fewer are released, 0 removes the line, a new product is appended.
     */
    public void changeQuantity(String id, String sku, int newQuantity) {
        Order o = get(id);
        if (o.getStatus() != OrderStatus.NEW && o.getStatus() != OrderStatus.CONFIRMED) {
            throw new IllegalStateException(id + " cannot be changed: " + o.getStatus());
        }
        if (newQuantity < 0) throw new IllegalArgumentException("quantity cannot be negative: " + newQuantity);
        List<OrderLine> lines = new ArrayList<OrderLine>(o.getLines());
        int index = -1;
        for (int i = 0; i < lines.size(); i++) {
            if (lines.get(i).getProduct().getSku().equals(sku)) index = i;
        }
        int current = index < 0 ? 0 : lines.get(index).getQuantity();
        if (index < 0) {
            if (newQuantity == 0) throw new IllegalArgumentException(sku + " is not in the order");
            Product p = products.findBySku(sku).orElseThrow(() -> new IllegalArgumentException("No such product: " + sku));
            inventory.reserve(sku, newQuantity);
            lines.add(new OrderLine(p, newQuantity));
            o.replaceLines(lines);
            return;
        }
        if (newQuantity == current) return;
        if (newQuantity == 0) {
            if (lines.size() == 1) throw new IllegalArgumentException("the last line of an order cannot be removed");
            inventory.release(sku, current);
            lines.remove(index);
        } else {
            Product p = lines.get(index).getProduct();
            if (newQuantity > current) inventory.reserve(sku, newQuantity - current);
            else inventory.release(sku, current - newQuantity);
            lines.set(index, new OrderLine(p, newQuantity));
        }
        o.replaceLines(lines);
    }

    /** Cancel a NEW or CONFIRMED order; its reserved stock becomes available again. */
    public void cancel(String id) {
        Order o = get(id);
        if (o.getStatus() == OrderStatus.SHIPPED || o.getStatus() == OrderStatus.CANCELLED) {
            throw new IllegalStateException(id + " cannot be cancelled: " + o.getStatus());
        }
        o.setStatus(OrderStatus.CANCELLED);
    }

    private static void requireStatus(Order o, OrderStatus expected) {
        if (o.getStatus() != expected) throw new IllegalStateException(o.getId() + " is " + o.getStatus() + ", expected " + expected);
    }
}
