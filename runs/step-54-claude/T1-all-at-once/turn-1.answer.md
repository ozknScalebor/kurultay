`Siparis.java` yapısını gördüm. Şimdi `toplamAdet()` metodunu ekliyorum:

Derleyip mevcut testleri çalıştırıyorum:

Mevcut testler geçti. Yeni metodun davranışını da, projenin dışında geçici bir sınıfla hızlıca doğrulayayım:

Doğrulama tamam. Geçici dosyaları temizleyip projenin durumunu kontrol ediyorum:

Tamamlandı. `Siparis` sınıfına `toplamAdet()` metodunu ekledim (src/siparis/Siparis.java:32):

```java
/** The total number of units in the order: the sum of the quantities of the lines. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

- Kalemlerin `adet()` değerlerini toplayıp `int` döndürüyor; boş siparişte `0` veriyor. Javadoc yorumunu, dosyadaki mevcut İngilizce yorum stiline uygun yazdım.
- Derleme başarılı; mevcut testlerin tümü geçti (`all tests passed`).
- Yeni metodu geçici bir sınıfla da doğruladım: boş sipariş → 0, tek kalem (2 adet) → 2, üç kalem (2+5+1) → 8. Geçici dosyalar temizlendi.

Projede yaptığım tek değişiklik `src/siparis/Siparis.java`; (`yerel-not.txt` diye izlenmeyen bir dosya vardı, ona dokunmadım.)