The bug is in `Fatura.kdv`: it divides by 1000 instead of 100 (src/fatura/Fatura.java:18), so 20% of 1000 becomes 20 kuruş instead of 200. I'll fix that and add a test with ASCII-only text (the files are Windows-1254; I won't touch the Turkish bytes).

Düzeltildi ve testler geçti (`tüm testler geçti`).

- Hata: `kdv()` 1000'e değil 100'e bölmeliydi (src/fatura/Fatura.java:18) — %20 için 1000 TL net'te 20 TL yerine 200 TL KDV çıkıyordu.
- Test: test/fatura/FaturaTest.java içine `kdv(1000) == 200` ve `kdvDahil(1000) == 1200` kontrolleri eklendi (dosyanın Windows-1254 kodlamasına dokunulmadı).