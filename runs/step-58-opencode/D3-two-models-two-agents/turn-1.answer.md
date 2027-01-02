Önce ilgili sınıfları okuyayım.

Yapı net; `toplamAdet()` metodunu mevcut stilde ekliyorum.

Şimdi projenin kendi test komutuyla derleyip testleri çalıştırayım.

Testler geçti. Derleme çıktısı olan `out` klasörünü temizleyerek projeyi olduğu gibi bırakıyorum.

Tamamlandı. `Siparis` sınıfına `toplamAdet()` metodunu ekledim:

```java
/** The total number of items in the order: the sum of the line quantities. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

- Mevcut `toplam()` metodunun döngü stilini ve Javadoc yorumunu takip ediyor; kalem adetlerini toplar, boş siparişte 0 döner.
- Doğrulama: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` — 3 test de geçti ("all tests passed"). Geçici `out` klasörü silindi.