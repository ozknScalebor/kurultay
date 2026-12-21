Sınıfları inceleyip `toplamAdet()` metodunu ekleyeceğim.

`toplam()` metodunun yanına, kalemlerin adetlerini toplayan `toplamAdet()` metodunu ekliyorum.

Şimdi derleyip testleri çalıştırıyorum.

Testler geçti. Derleme çıktısı `out/` klasörünü (başlangıçta yoktu) temizliyorum.

Tamamlandı. `Siparis` sınıfına `toplamAdet()` metodu eklendi:

- **`src/siparis/Siparis.java`**: `toplam()` metodunun hemen ardından, `kalemler` listesindeki her `Kalem`'in `adet()` değerini toplayan `public int toplamAdet()` eklendi (mevcut `toplam()` ile aynı döngü stili).
- **Doğrulama**: Projenin komutlarıyla derlendi ve `SiparisTest` çalıştırıldı — `all tests passed` (3/3 test ok).
- Derleme çıktısı olan `out/` klasörü temizlendi; projede yalnızca istenen değişiklik (7 satır ekleme) kaldı.