The `Siparis` class is clear. Adding `toplamAdet()` in the same style as the existing `toplam()` method:

`toplamAdet()` eklendi ve derleme/testler geçti.

**`src\siparis\Siparis.java`** içine, `toplam()` ile aynı stilde (aynı kısa döngü biçimi) şu metodu ekledim:

```java
/** The total number of items in the order: the sum of the line quantities. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

- Her kalemin `adet()` değerini toplayıp siparişteki toplam ürün adedini döner; boş siparişte `0` döner.
- Derleme başarılı, mevcut testlerin tamamı geçti (`all tests passed`).