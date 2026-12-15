The bug is integer division in `Kalem.tutar()` (src\siparis\Kalem.java:26): `indirimYuzde / 100` with two `int`s yields 0, so the discount is ignored.

Verifying the reported scenario (19,90 TL × 3, %15) with a quick throwaway class:

Düzeltildi. Sorun `Kalem.tutar()` içindeki tamsayı bölmesiydi: `indirimYuzde / 100` iki `int` olduğu için 0 veriyor, indirim hiç uygulanmıyordu (src\siparis\Kalem.java:26). `100.0` yapınca 19,90 × 3 − %15 = 50,75 TL çıkıyor (kontrol ettim). Mevcut testlerin tamamı geçiyor.

QA ekibine not: `test/siparis/SiparisTest.java` içinde indirimli kalem için test yok (örn. 19,90 TL × 3, %15 → 50,75 TL); bu hatayı yakalayamazdı, eklenmesi iyi olurdu.