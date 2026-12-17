Hata `kdv()` metodunda: `/ 1000` yerine `/ 100` olmalı (Kuruş cinsinden 100000 kuruş × 20 / 1000 = 2000 kuruş çıkıyor, o yüzden 1020 TL). Düzeltiyorum:

Şimdi bu hatayı yakalayan testi ekliyorum (1000 TL = 100000 kuruş):

Testler geçti. Derleme çıktısı olan `out/` klasörünü temizliyorum:

Düzeltildi:

- **Hata:** `Fatura.kdv()` içinde `net * kdvYuzde / 1000` yazılmış; yüzde hesabında bölen 100 olmalıydı. Bu yüzden 1000 TL'ye %20 KDV yerine %2'lik KDV eklenip 1020 TL çıkıyordu. `src/fatura/Fatura.java:18` artık `/ 100` kullanıyor.
- **Test:** `test/fatura/FaturaTest.java`'ya iki koşul eklendi — 100000 kuruş (1000 TL) için KDV 20000 kuruş ve KDV dahil 120000 kuruş (1200 TL) olmalı. Eski kodla bu testler 20000 yerine 2000 döndüğü için çökerdi.
- **Sonuç:** Derleme ve `java -cp out fatura.FaturaTest` çalıştırıldı, "tüm testler geçti" çıktısı alındı; derleme çıktısı `out/` temizlendi.