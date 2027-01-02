Önce ilgili dosyaları okuyayım.

`Siparis` sınıfına, mevcut `toplam()` metodunun döngü stiline uygun şekilde `toplamAdet()` metodunu ekliyorum.

Şimdi projenin test komutunu çalıştırıp doğrulayayım.

Testler geçti. Derleme çıktısı olan `out` klasörünü temizleyeyim.

`Siparis` sınıfına `toplamAdet()` metodu eklendi (`src/siparis/Siparis.java`):

```java
/** The total number of items in the order: the sum of the line quantities. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

Metot, kalemlerin `adet()` değerlerini toplayarak siparişteki toplam ürün adedini döndürüyor. Derleme ve mevcut testler sorunsuz geçti (`all tests passed`); derleme çıktısı olan `out` klasörü temizlendi, projede yalnızca istenen değişiklik kaldı.