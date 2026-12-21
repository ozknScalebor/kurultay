`Siparis` sınıfını ve ilgili sınıfları okuyup `toplamAdet()` metodunu ekleyeceğim.

Şimdi `toplamAdet()` metodunu, mevcut `toplam()` metodunun döngü stiline uygun şekilde ekliyorum.

Projeyi derleyip testleri çalıştırarak doğruluyorum.

Testler geçti. Doğrulama için oluşturduğum `out` klasörünü temizliyorum.

`toplamAdet()` metodu eklendi. `src/siparis/Siparis.java` içinde, mevcut `toplam()` metodunun döngü stiline uygun olarak kalemlerin adetlerini toplayıp `int` döndürüyor:

```java
/** The total number of units in the order. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

Doğrulama: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` — mevcut 3 test de geçti (`all tests passed`). Geçici `out` klasörü silindi.