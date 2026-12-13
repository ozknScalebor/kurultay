Hata `kdv()` metodunda: yüzdeye göre bölme `1000`'e değil `100`'e yapılmalı. Önce düzeltmeyi yapıyorum.

Şimdi hatayı yakalayan testi ekliyorum (net 1000 TL = 100000 kuruş, %20 KDV ile toplam 120000 kuruş olmalı).

Tamam. `kdv()` içindeki `/ 1000` hatası `/ 100` olarak düzeltildi (src/fatura/Fatura.java:18), %20 KDV ile net 100000 kuruş (1000 TL) için 120000 kuruş (1200 TL) kontrolünü yapan iki test eklendi. Testler geçti: "tüm testler geçti".