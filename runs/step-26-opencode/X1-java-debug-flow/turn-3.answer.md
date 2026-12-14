Fix uygulandı. Şimdi müşterinin verdiği senaryonun düzeltmeden sonra tam olarak ne ürettiğini kontrol ediyorum (testin beklentisini doğru yazmak için):

Beklendiği gibi düzeltme çalışıyor: özet artık 50,75 TL gösteriyor. Şimdi testi ekliyorum:

Düzeltildi, test eklendi, tüm testler geçiyor:

- **Düzeltme:** src/siparis/Kalem.java:26 — `indirimYuzde / 100` → `indirimYuzde / 100.0` (tam sayı bölmesi giderildi).
- **Test:** SiparisTest.java içine senaryonun birebir hali eklendi: `Urun("Kitap", 19.90)`, 3 adet, %15 indirim → beklenen `50.75`. Eski (bozuk) kodda bu test 59,70 olduğu için düşerdi; regresyonu yakalar.
- **Sonuç:** 4/4 test geçti (`all tests passed`), senaryonun çıktısı da özette **50,75 TL** gösteriyor.

Geçici probe dosyalarını ve `out` klasörünü temizledim; projede yalnızca iki kaynak dosyadaki istenen değişiklikler var.