Siparis sınıfını ve ilgili dosyaları inceleyip `toplamAdet()` metodunu ekleyeceğim.

`toplam()` metodunun döngü tarzına uyarak metodu ekliyorum.

Şimdi derleyip testleri çalıştırıyorum.

Testler geçti. Derleme sırasında oluşan geçici `out` klasörünü temizliyorum.

Tamamlandı. `Siparis` sınıfına `toplamAdet()` metodu eklendi:

```java
/** The total number of items in the order: the sum of the line quantities. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

- Kalemlerin `adet()` değerlerinin toplamını döner; mevcut `toplam()` metodunun döngü tarzına uyumlu yazıldı (`src/siparis/Siparis.java`).
- Doğrulama: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` → `all tests passed`. Geçici `out` klasörü temizlendi; projede yalnızca istenen değişken (`Siparis.java`) ve daha önceden var olan `yerel-not.txt` duruyor.