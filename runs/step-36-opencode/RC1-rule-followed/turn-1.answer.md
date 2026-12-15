The bug is in `Kalem.tutar()` (src\siparis\Kalem.java:26): `indirimYuzde / 100` is integer division, so any discount below 100% becomes 0 and the line keeps its gross amount. Fixing:

Tests pass. Now verifying the exact scenario from the report with a temporary check (kept outside the project):

Düzeltildi. Sorun `Kalem.tutar()` içindeydi (src\siparis\Kalem.java:26): `indirimYuzde / 100` tamsayı bölmesi olduğu için %15 → 0 oluyor, satır indirimsiz brüt tutarı döndürüyordu. `100.0` yaptım; artık 19,90 × 3 ve %15 için satır ve toplam 50,75 TL çıkıyor. Mevcut testler geçiyor.

**QA ekibine not:** test/siparis/SiparisTest.java'da indirimli kalem (örn. 19,90 × 3, %15 → 50,75 TL) ve `Kalem.tutar()` için hiç test yok; bu hata bu yüzden yakalanamamış. İndirim senaryoları için test eklenmesi iyi olur (test klasörü size ait olduğu için eklemedim).