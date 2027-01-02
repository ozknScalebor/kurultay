`Siparis.java`'ya bakıyorum; mevcut stil İngilizce yorumlarla yazılmış. Metodu ekliyorum:

`out` henüz yok. Şimdi derleyip testleri çalıştırıyorum:

Testler geçiyor. Yeni metodu da hızlıca doğrulamak için geçici bir kontrol yazıp proje dışında çalıştırıyorum:

Sınıf yolu dönüşümünden kaynaklı (MSYS yolları). `cygpath` ile Windows yolunu kullanıp tekrar deniyorum:

Doğrulama geçti. Şimdi geçici çıktıları temizleyip projeyi olduğu gibi bırakıyorum (sadece `Siparis.java` değişsin):

Tamamlandı. `Siparis` sınıfına `toplamAdet()` metodunu ekledim (src/siparis/Siparis.java:31):

```java
/** The total number of items in the order: the sum of the line quantities. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

- Kalemlerin `adet()` değerlerini toplayıp `int` döndürüyor; boş siparişte 0 veriyor.
- Mevcut testler geçti (`all tests passed`), geçici bir kontrole göre de 2+3 sipariş → 5, boş sipariş → 0 doğrulandı.
- Derleme çıktısı ve geçici dosyalar silindi; projede yalnızca `Siparis.java` değişti.