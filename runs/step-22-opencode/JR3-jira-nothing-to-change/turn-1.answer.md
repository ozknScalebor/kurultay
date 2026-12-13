Kurultay checked this issue and found nothing to change:
Kod istenen durumu zaten sağlıyor, bu yüzden değişiklik yapmadım ve commit atmadım.

- `Siparis.toplam()` (src/siparis/Siparis.java:28) toplamı `Math.round(t * 100) / 100.0` ile kuruşa (iki ondalık basamağa) yuvarlıyor; 10,005 gibi ara değerler döndürülen değerde görünmüyor.
- Müşteriye gösterilen özette de `String.format("%8.2f ...")` kullanıldığı için (src/siparis/Siparis.java:35-37) ekranda üçüncü basamak oluşmuyor.

Varsayımım: "yuvarlama" için `Math.round` (yarı yukarı) yeterlidir; kod zaten bu şartı karşıladığından issue'nun "değişiklik yapmayın, durumu yazın" maddesi uygulandı.

Derleme ve testler: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` — derleme başarılı, 4 testin tamamı geçti ("all tests passed").

If something is still missing, say what in the description or in a comment with @kurultay.