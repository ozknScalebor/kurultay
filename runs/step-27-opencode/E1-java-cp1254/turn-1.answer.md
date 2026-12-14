The cause is in `Fatura.kdv`: the percentage is divided by 1000 instead of 100. I will correct this with edits containing only ASCII characters and add a test.

Düzeltildi ve testler geçti:

- `src/fatura/Fatura.java:18` – KDV yüzdesi yanlışlıkla 1000'e değil 100'e bölünmeliydi; `net * kdvYuzde / 100` yapıldı.
- `test/fatura/FaturaTest.java:9-10` – `net = 100.000` kuruş için KDV'nin `20.000`, KDV dahil tutarın `120.000` olduğunu kontrol eden testler eklendi.
- `javac -encoding windows-1254 ... && java -cp out fatura.FaturaTest` komutu çalıştırıldı, "tüm testler geçti" çıktısı alındı. Derleme çıktısı olarak oluşan geçici `out` klasörü temizlendi.