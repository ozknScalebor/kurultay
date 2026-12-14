Kalem'deki indirim hatasına bakacağım — önce kaynak dosyaları ve testi okuyorum.

Kaynağı okudum. Hata `Kalem.tutar()` içinde: `indirimYuzde / 100` iki `int` arasında yapıldığı için tam sayı bölmesi oluyor — `%15` için `15 / 100 = 0` çıkıyor, indirim hiç uygulanmıyor (59,70 TL = indirimisiz brüt tutar). Düzeltiyorum:

Şimdi mevcut testleri derleyip çalıştırıyorum ve doğrulama için ortam bilgisini alıyorum:

Mevcut testler geçti. Şimdi bildirilen senaryoyu (19,90 TL × 3, %15 indirim) geçici bir kontrol sınıfıyla doğruluyorum — `test/` klasörüne dokunmadan:

Doğrulama başarılı. Geçici kontrol dosyasını temizliyorum:

Hata düzeltildi.

**Kök neden:** `src/siparis/Kalem.java` içindeki `tutar()` metodunda `indirimYuzde / 100` iki `int` arasında bölme olduğu için tam sayı bölmesi gerçekleşiyordu: `%15` için `15 / 100 = 0` çıkıyor, dolayısıyla indirim hiç uygulanmıyor ve satır brüt tutarı (59,70 TL) olduğu gibi toplama yansıyordu.

**Düzeltme:** Bölme `100.0` ile yapılacak şekilde değiştirildi:

```java
return brut * (1 - indirimYuzde / 100.0);
```

**Doğrulama:**
- Mevcut testler: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` → **all tests passed**
- Bildirilen senaryo (19,90 TL × 3, %15 indirim) geçici bir kontrol sınıfıyla doğrulandı: satır tutarı 50,745 → sipariş toplamı **50,75 TL** ✓ (geçici dosya silindi, `test/` klasörüne dokunulmadı)

**QA ekibine not:** `test/siparis/SiparisTest.java` içinde satır indirimini kapsayan hiçbir test yok — mevcut üç test de `%0` indirimli kalem kullanıyor. İndirimli kalem senaryosu için bir test eklenmeli (örn. 19,90 × 3 ve %15 → toplam 50,75; ayrıca %0 ve %100 sınır durumları). Kural gereği `test/` klasörüne ben dokunmadım.