Kurultay checked this issue and found nothing to change:
The `toplam()` method in Siparis.java:25-29 already rounds to two decimals (`Math.round(t * 100) / 100.0`). Let me verify the build and tests pass, plus check the 10,005 edge case behavior.

The edge case (3 × 3,335 TL = 10,005) rounds to 10,00 TL — no three-digit intermediate. Now cleaning up the throwaway check:

Durum: kod zaten istenen şekilde çalışıyor, değişiklik gerekmedi.

- `Siparis.toplam()` (src/siparis/Siparis.java:25-29) toplamı zaten kuruşa yuvarlıyor: `Math.round(t * 100) / 100.0`; özette de `%.2f` ile iki basamak görünüyor.
- Varsayımım: 10,005 gibi ara değeri doğrulamak için klasörde geçici bir kontrol yazdım (3 × 3,335 TL = 10,005 → 10,00 TL olarak yuvarlanıyor, üç basamak görünmüyor); kontrolü ve derleme çıktısını sildim, klasörde hiçbir iz kalmadı.
- Build ve testler: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` → 3/3 test geçti ("all tests passed").
- `git status` temiz; yapacak değişiklik olmadığı için commit atmadım.

If something is still missing, say what in the description or in a comment with @kurultay.