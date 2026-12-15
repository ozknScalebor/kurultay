Kurultay checked this issue and found nothing to change:
`Siparis.toplam()` at src/siparis/Siparis.java:28 already rounds to kuruş (`Math.round(t * 100) / 100.0`) and `ozet()` formats with `%.2f`. Let me verify with the build and tests.

Değişiklik gerekmedi – kod zaten istenen davranışı yapıyor:

- `Siparis.toplam()` (src/siparis/Siparis.java:28) toplamı `Math.round(t * 100) / 100.0` ile iki ondalık basamağa, yani kuruşa yuvarlıyor; 10,005 gibi ara değerler dönerken zaten kuruşa yuvarlanıyor.
- `Siparis.ozet()` (src/siparis/Siparis.java:35-37) tutarları `%8.2f` ile biçimlendirerek ekranda iki basamak gösteriyor, üç basamakla görünme durumu yok.

Build ve testler sorunsuz geçti (`javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` → all tests passed). Koddan `git status` temiz; yapılacak değişiklik olmadığı için commit de yok. Varsayımım: istenen davranış `toplam()` dönerken yuvarlama olarak değerlendirildi (hem toplamayı hem görüntüyü kapsıyor) ve kod bu iki noktada da zaten doğru olduğu için hiçbir dosyaya dokunulmadı.

If something is still missing, say what in the description or in a comment with @kurultay.