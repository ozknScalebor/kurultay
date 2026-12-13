Önce düzeltmenin iki varyantını (basit `100.0` düzeltmesi vs ondalık-duyarlı hesap) geçici klasörde müşterinin senaryosuyla karşılaştırıp hangisinin 50,75'i verdiğini göreyim:

Deneme sonuçları net: basit `100.0` düzeltmesi bile müşterinin senaryosunda tam 50,75 veriyor (satır ve toplam). O halde öngördüğüm tek satırlık minimal düzeltmeyi uygulayıp testleri ekliyorum:

Şimdi müşterinin birebir senaryosunu yakalayan testi ekliyorum (eski haliyle fail edecek şekilde):

Şimdi projenin komutlarıyla derleyip testleri çalıştırıyorum:

Bir test beklentimde hesap hatası yapmışım: 2 adet × 19,90 = 39,80'in yarısı **19,90**'dır (9,95 değil — o tek adedin yarısı olurdu). Kod doğru, beklentiyi düzeltiyorum:

Tamamdır, düzeltildi ve testler geçiyor.

## Yapılan değişiklikler

**Düzeltme** — src/siparis/Kalem.java:26: tam sayı bölmesi kaldırıldı:
```java
return brut * (1 - indirimYuzde / 100.0);   // önceden: indirimYuzde / 100
```
Uygulamadan önce iki varyantı (`100.0` ve `(100 - indirimYuzde) / 100.0`) geçici klasörde müşterinin senaryosuyla karşılaştırdım; ikisi de 50,75 verdi, minimal olanı seçtim.

**Testler** — test/siparis/SiparisTest.java'ya müşterinin birebir senaryosunu ve uç durumları yakalayan 5 kontrol eklendi:
- 3 × 19,90 @ %15 → satır tutarı 50,745 ve sipariş toplamı 50,75 (eski kodda 59,70 çıkardı, yani bu test eski hatayı **fail** ediyordu)
- Özet metninde "50.75 TL" göründüğü kontrolü (`ozet()` müşteriye giden çıktı olduğu için ayrıca test edildi)
- %50 ve %100 indirim uç durumları

**Sonuç:**
```
ok   one line: 3 books, %15 discount
ok   customer case: 3 books, %15 discount
ok   half price
ok   full discount
ok   summary shows discounted total
all tests passed
```

Not: İlk çalıştırmada "half price" testi fail etti — kod değil, benim test beklentim yanlıştı (39,80'in yarısı 9,95 değil 19,90); beklentiyi düzelttim. Daha önce bahsettiğim ikincil risk (çok kalemlerde 1 kuruşluk double yuvarlama farkı) hâlâ teorik olarak mevcut; kalıcı çözüm istersen `BigDecimal`/kuruş-tabanlı hesap geçişi ayrı bir iş olarak yapılabilir.