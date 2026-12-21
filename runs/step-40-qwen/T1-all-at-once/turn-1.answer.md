Önce ilgili sınıfları okuyorum.

Yapı net. `Siparis` sınıfına, mevcut `toplam()` ile aynı döngü tarzında `toplamAdet()` metodunu ekliyorum.

Doğrulamak için mevcut test sınıfına `toplamAdet` kontrolleri ekleyip testleri çalıştırıyorum.

Testler geçti. Derleme çıktısı olan `out/` klasörünü temizliyorum.

Tamamlandı:

- **`src/siparis/Siparis.java`**: Kalemlerin adetlerinin toplamını dönen `public int toplamAdet()` metodunu, mevcut `toplam()` ile aynı döngü tarzında ekledim.
- **`test/siparis/SiparisTest.java`**: Doğrulama için üç durum ekledim — boş sipariş (0), tek kalem (2), iki kalem (2+3=5).

Doğrulama: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` — tüm testler geçti (`all tests passed`). Derleme çıktısı olan `out/` klasörünü sildim.