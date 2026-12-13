Kurultay checked this issue and found nothing to change:
The code at src/siparis/Siparis.java:25-29 already rounds to kuruş with `Math.round(t * 100) / 100.0`, and `ozet()` formats with `%8.2f`. Per the issue ("kod zaten böyleyse değişiklik yapmayın"), I'll verify with the build and tests without changing anything.

**Durum: Değişiklik gerekmedi — kod istenen davranışı zaten içeriyor.**

- `Siparis.toplam()` (src/siparis/Siparis.java:28) toplamı `Math.round(t * 100) / 100.0` ile kuruşa (iki ondalık basamağa) yuvarlıyor; 10,005 gibi ara değerler dışarı çıkmıyor.
- Müşteriye gösterilen `ozet()` de `%8.2f` ile iki basamaklı biçimlendiriyor (src/siparis/Siparis.java:35,37).

Bundan dolayı hiçbir dosya değişmedi, commit de yapılmadı. Derleme ve testler başarılı geçti:

```
javac -d out src/siparis/*.java test/siparis/*.java  → derleme sorunsuz
java -cp out siparis.SiparisTest                     → 3/3 test geçti ("all tests passed")
```

If something is still missing, say what in the description or in a comment with @kurultay.