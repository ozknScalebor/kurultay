Önce ilgili dosyaları okuyorum.

Kod net; `toplamAdet()` metodunu `toplam()`'ın yanına, mevcut stille ekliyorum.

Mevcut test dosyasına da yeni metodu kapsayan birkaç test ekleyip çalıştırıyorum.

Testler geçti. Derleme çıktısı olan `out/` klasörünü temizliyorum.

Tamamlandı. `Siparis` sınıfına `toplamAdet()` metodu eklendi:

- **src/siparis/Siparis.java** — kalemlerin adetlerini toplayan `public int toplamAdet()`, mevcut `toplam()` stiliyle (tek satırlık döngü) eklendi.
- **test/siparis/SiparisTest.java** — tek kalem, iki kalem ve boş sipariş için üç test eklendi.

Doğrulama: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` → tüm testler geçti (`all tests passed`). Derleme çıktısı olan `out/` klasörü silindi; projede yalnızca istenen değişiklikler kaldı.