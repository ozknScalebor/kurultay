Kalem'deki satır indiriminin toplama yansımama sorununu inceleyeceğim. Önce kaynak dosyaları ve testi okuyorum.

Sorunu buldum: `Kalem.tutar()` içinde `indirimYuzde / 100` ifadesindeki iki sayı da `int` olduğu için tam sayı bölmesi yapılıyor; `15 / 100 = 0` çıkıyor ve indirim hiç uygulanmıyor. Düzeltiyorum.

Şimdi projenin komutlarıyla derleyip testleri çalıştırıyorum.

Resmi testler geçti; ancak mevcut testler indirimli satırı hiç kapsamıyor. Kullanıcının verdiği senaryoyu (19,90 TL × 3, %15 → 50,75 TL) ayrıca doğrulayacağım. Bunun için geçici bir kontrol sınıfı kullanıp sileceğim (test/ klasörüne dokunmuyorum).

Senaryo beklendiği gibi 50,75 TL verdi. Şimdi geçici dosyaları ve derleme çıktısını temizliyorum.

Düzeltildi.

**Hata:** `Kalem.tutar()` içinde `indirimYuzde / 100` ifadesindeki iki işlenen de `int` olduğu için tam sayı bölmesi yapılıyordu; `%15` için `15 / 100 = 0` çıkıyor, çarpan `1` kalıyor ve indirim hiç uygulanmıyordu — bu yüzden toplam 59,70 TL'ye düşüyordu.

**Düzeltme** (`src/siparis/Kalem.java`, `tutar()`): bölme artık `indirimYuzde / 100.0` olarak ondalıklı yapılıyor.

**Doğrulama:**
- Projenin komutuyla derleme + test: `all tests passed` (3/3).
- Verdiğiniz senaryoyu geçici bir sınıfla kontrol ettim: 19,90 × 3 = 59,70 brut, `%15` ile kalem tutarı 50,745, `Siparis.toplam()` yuvarlanmış **50,75 TL** ✓. Geçici sınıf ve `out` klasörü silindi; projede yalnızca tek satırlık düzeltme kaldı.

**QA ekibine not:** `test/siparis/SiparisTest.java` içinde indirimli satırı kapsayan hiçbir test yok (mevcut üç test de indirimsiz siparişleri ölçüyor); bu yüzden hata yakalanmamıştı. `19,90 × 3, %15 indirim → toplam 50,75 TL` (ve varsa kalem tutarı 50,745) beklenmesini deneyen bir test eklenmesini öneririm. Ben test klasörüne dokunmadım.