Sipariş sınıfını ve ilgili sınıfları okuyup metodun nasıl eklenmesi gerektiğini inceleyeceğim.

Yapı net: `Kalem.adet()` var, `Siparis` içinde kalemler üzerinden toplam hesaplanıyor. Metodu `toplam()`'ın yanına, var olan kod stiline uygun ekliyorum.

Metot eklendi. Yeni davranışı doğrulamak için test dosyasına da birkaç satır ekleyeceğim.

Şimdi projenin test komutuyla doğruluyorum:

Testler geçti. Derleme çıktısı olan geçici `out` klasörünü temizleyip işi bitiriyorum:

Tamamlandı. `toplamAdet()` metodu `Siparis` sınıfına eklendi:

- **src/siparis/Siparis.java** – `toplam()`'ın yanına, kalemlerin adetlerinin toplamını dönen `public int toplamAdet()` metodu eklendi (mevcut kod stiliyle: tek satırlık döngü, İngilizce Javadoc).
- **test/siparis/SiparisTest.java** – Yeni davranışı doğrulamak için üç test eklendi: tek kalem, birden çok kalem ve boş sipariş.

Doğrulama: projenin test komutu çalıştırıldı, tüm testler geçti (`all tests passed`). Geçici `out` klasörü silindi; projede yalnızca istenen değişiklikler kaldı.