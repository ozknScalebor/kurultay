`Siparis` sınıfına `toplamAdet()` metodunu ekledim (`src/siparis/Siparis.java`):

```java
/** The total number of items in the order: the sum of the quantities of the lines. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

Metot, mevcut `toplam()` ile aynı döngü stilinde, kalemlerin adetlerini toplayıp `int` döndürüyor. Derleme ve testler geçti: `all tests passed`.