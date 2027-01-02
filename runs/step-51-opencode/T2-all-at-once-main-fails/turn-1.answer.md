Kod yapısını gördüm. `Siparis` sınıfına, `toplam()` metodunun tarzına uygun şekilde `toplamAdet()` metodunu ekliyorum:

Şimdi derleyip testleri çalıştırıyorum:

Tamamlandı. `src\siparis\Siparis.java` dosyasına `toplamAdet()` metodunu ekledim:

```java
/** The total number of items in the order: the sum of the line quantities. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

Metod, mevcut `toplam()` metodunun tarzına uygun olarak kalemlerin adetlerini toplayıp döndürüyor; boş siparişte `0` veriyor. Derleme ve mevcut testler başarılı ("all tests passed").