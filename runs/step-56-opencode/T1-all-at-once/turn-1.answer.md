`Siparis` sınıfına `toplamAdet()` metodu eklendi (src\siparis\Siparis.java, `toplam()` metodunun hemen altında, aynı stilde):

```java
/** The total number of items in the order: the sum of the quantities of the lines. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

Her kalemin `adet()` değerini toplayıp siparişin toplam ürün adedini döner. Derleme ve mevcut testler sorunsuz geçti (`all tests passed`); geçici `out` klasörünü temizledim.