Sipariş sınıfını ve ilgili sınıfları okuyup metodu ekleyeceğim.

Yapı net. `toplamAdet()` metodunu mevcut `toplam()` metodunun stilinde ekliyorum.

Şimdi derleyip testleri çalıştırıyorum.

Testler geçti. Derleme çıktısı klasörünü temizleyeyim.

`out/` gitignore'da ama kurallara göre test çalıştırma çıktısını temizlemem gerekiyor.

Tamamlandı. `Siparis` sınıfına `toplamAdet()` metodu eklendi:

```java
/** The total number of items in the order: the sum of the quantities of the lines. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

- Metot, her kalemin `adet()` değerini toplayıp siparişteki toplam ürün adedini döndürüyor; mevcut `toplam()` metodunun döngü stiline uygun yazıldı.
- Doğrulama: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` çalıştırıldı, mevcut 3 test de geçti ("all tests passed").
- Test sonrası `out/` klasörü silindi; projede yalnızca istenen değişiklik kaldı.