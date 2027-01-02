`Siparis` sınıfına `toplamAdet()` metodunu ekledim (`src/siparis/Siparis.java`):

```java
/** The total number of items in the order: the sum of the quantities of the lines. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

Kalemlerin `adet()` değerlerini toplayıp döndürüyor; sınıftaki `toplam()` metoduyla aynı döngü stilinde yazıldı. Derleme ve mevcut testler geçiyor (`all tests passed`), derleme çıktısı klasörünü de temizledim.