Önce ilgili dosyaları okuyup mevcut yapıyı ve kodlama alışkanlıklarını inceleyeceğim.

Yapı net: `Kalem.adet()` üzerinden kalemlerin adetlerini toplayan bir metot ekleyeceğim, mevcut `toplam()` stilinde. Ayrıca projenin kendi test alışkanlığına uygun şekilde buna bir test de ekleyeceğim.

Şimdi projenin belirtilen komutuyla derleyip testleri çalıştırıyorum.

Testler geçti. Kurultay kuralı gereği, derleme çıktısı olan `out/` klasörünü temizliyorum.

Tamamlandı. `Siparis` sınıfına `toplamAdet()` metodu eklendi:

```java
/** The total number of items in the order: the sum of the quantities of the lines. */
public int toplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

- **`src/siparis/Siparis.java`**: Kalemlerin adetlerini toplayan metot, mevcut `toplam()` stilinde yazıldı.
- **`test/siparis/SiparisTest.java`**: Yeni davranış için iki test eklendi (boş sipariş → 0, iki kalem 2+3 → 5).

Doğrulama: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` — 5 testin tamamı geçti (`all tests passed`). Derleme çıktısı `out/` klasörü temizlendi; projede yalnızca istenen değişiklikler duruyor.