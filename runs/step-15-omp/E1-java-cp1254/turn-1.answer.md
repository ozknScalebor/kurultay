Files are windows-1254 encoded. Converting for reading:

Bug found: `kdv()` divides by 1000 instead of 100 — 20% becomes 2%. Fixing and adding the catching test:

`edit` refuses the non-UTF-8 (windows-1254) files, so applying ASCII-only changes with sed, byte-safe for that encoding:

Both edits applied (earlier failure was just the chained grep). Building and running tests:

Düzeltildi. Kök neden: `src/fatura/Fatura.java` içinde `kdv()` oranı yanlış bölmekteydi — `/ 1000` yazılmış, `%20` böylece `%2`'ye düşüyor (1000 + 20 = 1020). `/ 100` yapıldı; artık `kdvDahil(1000) = 1000 + 200 = 1200`.

Yapılan değişiklikler:
- `src/fatura/Fatura.java:18` — `return net * kdvYuzde / 1000;` → `return net * kdvYuzde / 100;`
- `test/fatura/FaturaTest.java` — hatayı yakalayan iki iddia eklendi: `f.kdv(1000) == 200` ve `f.kdvDahil(1000) == 1200` (eski kodla ikincisi 1020 dönerdi, test kırmızı olurdu).

Not: Dosyalar Windows-1254 kodlamalı ve öyle kalmalı (sınıf yorumunda istenmiş); `edit` aracı UTF-8 dışı dosyayı reddettiği için değişiklikleri yalnızca ASCII içeren satırlarla sed ile uyguladım — mevcut Türkçe karakter baytlarına dokunulmadı.

Doğrulama: `javac -encoding windows-1254 -d out src/fatura/*.java test/fatura/*.java && java -cp out fatura.FaturaTest` → derleme temiz, çıktı `tüm testler geçti`.