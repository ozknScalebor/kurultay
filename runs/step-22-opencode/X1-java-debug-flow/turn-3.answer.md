Düzeltmeyi yaptım. Testi yazmadan önce bu senaryonun gerçek double sonucunu doğrulayayım (yuvarlama kenar durumu olmasın diye):

Sonuç doğru: satır 50,745, sipariş toplamı 50,75. Şimdi testi ekleyeyim:

Tamamlandı:

- **Düzeltme:** `Kalem.tutar()` içinde `indirimYuzde / 100` → `indirimYuzde / 100.0` (src/siparis/Kalem.java:26)
- **Test:** Müşteri senaryosu eklendi — `19,90 TL x 3, %15 indirim` beklenen `50.75` (test/siparis/SiparisTest.java). Eski kodda bu test `59.70` döndüğü için düşerdi.
- **Test sonucu:** 4 testin tamamı geçti — `all tests passed`