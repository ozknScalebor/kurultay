Sipariş sınıfını ve ilgili sınıfları okuyup metodun nasıl ekleneceğine bakıyorum.

`Kalem.adet()` üzerinden adetlerin toplamını döndüren metodu, mevcut `toplam()` metodunun stilinde ekliyorum.

Test dosyasına da `toplamAdet()` için kontroller ekleyip çalıştırıyorum.

Testler geçti. Derleme çıktısı olan geçici `out` klasörünü temizliyorum.

`toplamAdet()` metodu eklendi ve testler geçti.

**Yapılan değişiklikler:**
- `src/siparis/Siparis.java` — `toplam()` metodunun hemen altına, kalemlerin adetlerinin toplamını döndüren `toplamAdet()` metodu eklendi; mevcut `toplam()` stiliyle aynı döngü yapısı kullanıldı:
  ```java
  public int toplamAdet() {
      int t = 0;
      for (Kalem k : kalemler) t += k.adet();
      return t;
  }
  ```
- `test/siparis/SiparisTest.java` — üç yeni kontrol eklendi: tek kalem (2), iki kalem (2+3=5) ve boş sipariş (0).

**Doğrulama:** `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` komutu çalıştırıldı; 6 testin tamamı geçti (`all tests passed`). Geçici `out` klasörü silindi; projede yalnızca istenen değişiklikler duruyor.