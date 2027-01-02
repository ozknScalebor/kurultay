Kod yapısını gördüm. `Siparis` sınıfına `toplamAdet()` metodunu ekliyorum:

Şimdi derleyip testleri çalıştırıyorum:

Testler geçti. `out` klasörünün git durumunu kontrol ediyorum (derleme artığı mı diye):

Tamamlandı. `Siparis` sınıfına `toplamAdet()` metodunu ekledim (src/siparis/Siparis.java:31):

```java
/** The total quantity of items in the order, summed over the lines. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

Mevcut `toplam()` metodunun stiline uygun yazıldı; her kalemin `adet()` değerini toplayıp siparişin toplam ürün adedini `int` olarak döndürüyor. Boş siparişte 0 döner.

Doğrulama: derleme başarılı, mevcut testlerin tamamı geçti (`all tests passed`). Projedeki tek değişiklik `Siparis.java` — `yerel-not.txt` dosyası tarafımdan oluşturulmadı, dokunulmadı.