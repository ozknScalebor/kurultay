Hata `Fatura.kdv` içinde: yüzdeyi 100 yerine 1000'e bölüyor. Düzeltiyorum ve test ekliyorum.

Düzeltildi ve testler geçti.

- Hata: `Fatura.kdv` içinde KDV yüzdesi 100 yerine 1000'e bölünüyordü (src/fatura/Fatura.java:18). Artık `/ 100` — net 1000 TL × %20 → KDV 200 TL, toplam 1200 TL.
- Test: `test/fatura/FaturaTest.java` içine kuruş cinsinden iki kontrol eklendi: `kdv(100000) == 20000` ve `kdvDahil(100000) == 120000`.
- Test sonucu: `tüm testler geçti`; her iki dosyanın kodlaması (Windows-1254) ve CRLF satır sonları korundu.