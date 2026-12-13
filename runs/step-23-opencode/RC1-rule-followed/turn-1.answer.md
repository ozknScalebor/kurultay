Bug bulundu: `Kalem.tutar()` içinde `indirimYuzde / 100` tamsayı bölmesi olduğu için indirim hep 0 çıkıyor. Önce test dosyasına bakayım.

Bug: `Kalem.tutar()` içinde `indirimYuzde / 100` tamsayı bölmesi — 15/100 = 0 olduğu için indirim hiç uygulanmıyor. Önce kayan nokta davranışını doğrulayayım (19,90 × 3 × 0,85 = 50,745 → yuvarlama 50,75 vermeli):

Kayan nokta kontrolü: düzeltme sonrası `toplam()` 50,75 verecek. Şimdi tek satırlık hatayı düzeltiyorum:

Sorundaki senaryoyu da hızlıca doğrulayayım:

Düzeltildi: `Kalem.java:26` içinde `indirimYuzde / 100` tamsayı bölmesi olduğu için indirim hep 0 çıkıyordu; `/ 100.0` yaptım. Artık 19,90 TL × 3 ve %15 indirimde satır ve toplam 50,75 TL; mevcut testler geçiyor.

**QA ekibine not:** `test/siparis/SiparisTest.java` içinde indirimli kalem için test yok (örn. 19,90 × 3 %15 → 50,75 bekleyen bir `esit(...)`); bu hata bu yüzden yakalanamamıştı. Test/ klasörüne dokunmadım, uygun bir test eklemenizi öneririm.