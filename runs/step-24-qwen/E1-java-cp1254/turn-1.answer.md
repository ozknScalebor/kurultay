Dosyaları okuyarak KDV hesaplama mantığını inceleyeceğim; ardından düzeltme, test ve çalıştırma adımlarını yapacağım.

Bug buldum: `Fatura.kdv` içinde `net * kdvYuzde / 1000` hesaplanıyor — binde bir yerine yüzde hesaplanmalı (`/ 100`). 1000 kuruş net, %20 için 20 kuruş KDV → 1020 çıkıyor; 200 KDV → 1200 olmalı. Önce test dosyasının bayt kodlamasını doğrulayayım (Windows-1254 korunmalı):

Test dosyasının baytları aslında doğru CP1254 ("açıklama", "sıfır tutar" gibi); sadece görüntülemede bozuk görünüyordu — dokunmama gerek yok. Şimdi hatayı düzeltiyorum:

Şimdi bu durumu yakalayan testi ekliyorum (net=1000 → kdv 200, kdv dahil 1200):

Düzenlemenin kodlamayı bozmadığını doğrulayıp testleri çalıştırıyorum:

Kodlama ve CRLF sorunsuz, Kurultay harfleri geri yüklemiş. Şimdi derleyip testleri çalıştırıyorum:

Tamamlandı. Sorun ve yapılanlar:

**Hata:** `src\fatura\Fatura.java` içinde KDV hesabı yanlışlıkla binde bir yapılmıştı:
```java
return net * kdvYuzde / 1000;   // 1000 × 20 / 1000 = 20 → toplam 1020
```

**Düzeltme:** `src\fatura\Fatura.java:18` — `/ 1000` → `/ 100`. Artık 1000 net, %20 KDV ile 1000 + 200 = **1200**.

**Yeni test:** `test\fatura\FaturaTest.java` — `kdv(1000) == 200` ve `kdvDahil(1000) == 1200` kontrolleri eklendi (eski kodda ikisi de patlıyordu, yani hatayı yakalıyor).

**Doğrulama:** `javac -encoding windows-1254 ...` derlemesi temiz, `java -cp out fatura.FaturaTest` çıktısı: `tüm testler geçti`.

Windows-1254 kodlama ve CRLF satır sonları korundu (bayt düzeyinde doğruladım).