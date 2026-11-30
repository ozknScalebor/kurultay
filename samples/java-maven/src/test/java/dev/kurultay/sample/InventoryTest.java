package dev.kurultay.sample;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;

import org.junit.Test;

public class InventoryTest {
  @Test
  public void addsAndCounts() {
    Inventory inv = new Inventory();
    inv.add("bolt", 3);
    inv.add("bolt", 2);
    inv.add("nut", 1);
    assertEquals(5, inv.count("bolt"));
    assertEquals(0, inv.count("washer"));
    assertEquals(6, inv.total());
  }

  @Test
  public void refusesNonPositiveCounts() {
    assertThrows(IllegalArgumentException.class, () -> new Inventory().add("bolt", 0));
  }

  @Test
  public void buildsWithAPlatformProfile() {
    // the surefire setting passes the profile's platform name; unresolved it would stay "${platform.name}"
    String p = System.getProperty("platform", "");
    assertFalse("platform: " + p, p.isEmpty() || p.startsWith("${"));
  }
}
