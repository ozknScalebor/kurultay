Kurultay checked this issue and found nothing to change:
KUR-3'ün istediği yuvarlama kodda zaten var: `Siparis.toplam()` (src/siparis/Siparis.java:28) toplamı `Math.round(t * 100) / 100.0` ile kuruşa yuvarlıyor, `ozet()` de çıktıyı `%8.2f` ile iki basamaklı gösteriyor. Sorunta demirindeki talimata göre değişiklik yapmıyorum; derleyip testleri çalıştırarak doğrulayayım:

Değişiklik gerekmedi; kod zaten istenen davranışı yapıyor:

- **`Siparis.toplam()`** (src/siparis/Siparis.java:28) satır tutarlarını toplayıp `Math.round(t * 100) / 100.0` ile sonucu kuruşa yuvarlıyor; dönen değer hiçbir zaman üçüncü basamağı taşımıyor (10,005 gibi ara değerler dönmüyor).
- **`Siparis.ozet()`** (src/siparis/Siparis.java:35-37) hem kalem tutarlarını hem toplamı `%8.2f` ile ekranda iki basamaklı gösteriyor.

**Durum:** KUR-3 talebi mevcut kodla karşılanıyor, sorunla birlikte "değişiklik yapmayın, durumu yazın" denildiği için kod değiştirilmedi ve commit atılmadı.

**Derleme/test:** `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` başarılı; 3 test de geçti ("all tests passed").

If something is still missing, say what in the description or in a comment with @kurultay.