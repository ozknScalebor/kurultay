Sipariş sınıfını ve ilgili dosyaları okuyup `toplamAdet()` metodunu ekleyeceğim.

Yapı net. `Siparis` sınıfına, mevcut `toplam()` metodunun döngü stilinde uyumlu bir `toplamAdet()` ekliyorum ve test dosyasına da doğrulama testleri koyuyorum.

Şimdi derleyip testleri çalıştırıyorum:

Testler geçti. Derleme çıktısı olan `out` klasörünü temizliyorum:

`toplamAdet()` metodu eklendi ve doğrulandı.

**Değişiklikler:**
- `src/siparis/Siparis.java` — Kalemlerin adetlerini toplayan `toplamAdet()` metodu eklendi; mevcut `toplam()` metodunun döngü stiliyle uyumlu yazıldı:
  ```java
  public int toplamAdet() {
      int t = 0;
      for (Kalem k : kalemler) t += k.adet();
      return t;
  }
  ```
- `test/siparis/SiparisTest.java` — Üç yeni test eklendi: boş sipariş (0), tek kalem (2), iki kalem (2+5=7).

**Doğrulama:** Derleme ve testler başarılı — 6 testin tümü geçti (`all tests passed`). Geçici `out` klasörü silindi; projede yalnızca istenen değişiklikler duruyor.