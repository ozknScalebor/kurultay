Kurultay checked this issue and found nothing to change:
`Siparis.toplam()` already rounds to kuruş (`Math.round(t * 100) / 100.0` at src/siparis/Siparis.java:28) and `ozet()` prints with `%.2f`, so the requirement is met — no code change needed. Let me run the build and tests to confirm:

Build artifacts should be cleaned up since they're not part of the requested work:

KUR-3 zaten karşılanmış durumda, kod değişikliği yapmadım:

- `Siparis.toplam()` kuruşa yuvarlıyor: `Math.round(t * 100) / 100.0` (src/siparis/Siparis.java:28)
- `Siparis.ozet()` çıktısı `%8.2f` ile iki basamaklı gösteriyor; 10,005 gibi ara değerler ekranda üç basamakla görünmez

Durum: `javac` derlemesi sorunsuz, `siparis.SiparisTest` 3/3 test geçti ("all tests passed"). Derleme sırasında oluşan `out` klasörünü temizledim; projede hiçbir değişiklik bırakılmadı, commit atılmadı.

If something is still missing, say what in the description or in a comment with @kurultay.