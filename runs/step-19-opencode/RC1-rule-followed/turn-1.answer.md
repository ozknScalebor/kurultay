Hata, `Kalem.java:26` dosyasında `indirimYuzde / 100` bölünmesindeki `int` bölünmesidir; %15 için bu `0` olur, dolayısıyla indirim kaybolur. Testleri kontrol ediyorum, ardından düzelteceğim:

Sorundaki senaryoyu doğruluyorum (19,90 × 3, %15):

Düzeltildi: `src/siparis/Kalem.java:26` satırında `indirimYuzde / 100` tamsayı bölmesi yapıyordu (15/100 = 0), bu yüzden indirim uygulanmıyordu. `100.0` yaparak düzelttim; artık 19,90 × 3 ve %15 için toplam 50,75 TL çıkıyor (doğruladım). Mevcut testler de geçiyor.

**QA ekibine not:** `test/siparis/SiparisTest.java` içinde satır indirimini test eden hiçbir test yok (`ekle(urun, adet, indirimYuzde)` ve `Kalem.tutar()` indirimli senaryoları kapsanmıyor); bu hatanın kaçmasının nedeni bu. İndirimli kalem ve toplama yansıması için test eklenmesini öneririm — test klasörüne ben dokunmadım.