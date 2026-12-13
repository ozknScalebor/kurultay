Dosyaları inceledim. Hata `Fatura.java:18` içinde: KDV `%` oranı olarak tutuluyor, ama yüzde yerine **binde** hesaplanıyor (`/ 1000`), doğrusu `/ 100` olmalı. Dosyalar Windows-1254 kodlamalı olduğu için düzenlemeyi PowerShell ile aynı kodlamayla yapıyorum (Türkçe karakterler bozulmasın):

Değişiklikleri doğrulayıp testleri çalıştırıyorum:

Düzeltildi ve testler geçti.

- **Hata:** `src/fatura/Fatura.java:18` içinde KDV yüzde yerine binde gibi hesaplanıyordu (`/ 1000`); `/ 100` yapıldı.
- **Yeni test:** `test/fatura/FaturaTest.java:9` — net 1000 TL (100000 kuruş) ve %20 KDV için KDV dahil 120000 kuruş (1200 TL) olmalı; eski kodda 102000 çıkacağı için bu test hatayı yakalar.
- **Sonuç:** `javac -encoding windows-1254 -d out ... && java -cp out fatura.FaturaTest` → "tüm testler geçti" (çıkış kodu 0). Dosyalar Windows-1254 kodlamasıyla korunarak düzenlendi.