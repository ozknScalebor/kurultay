package dev.kurultay.sample;

import java.util.LinkedHashMap;
import java.util.Map;

/** A tiny stock list: items and their counts. */
public final class Inventory {
  private final Map<String, Integer> items = new LinkedHashMap<>();

  /** Adds count pieces of an item (count must be positive). */
  public void add(String item, int count) {
    if (count <= 0) throw new IllegalArgumentException("count must be positive");
    items.merge(item, count, Integer::sum);
  }

  /** How many pieces of the item are in stock. */
  public int count(String item) {
    return items.getOrDefault(item, 0);
  }

  /** All pieces of all items. */
  public int total() {
    return items.values().stream().mapToInt(Integer::intValue).sum();
  }
}
