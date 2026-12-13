Hemen uyguluyorum: önce `Kalem.tutar()` içindeki tek satırlık düzeltme, sonra bu senaryoyu yakalayan testler (aynı zamanda %50 ve %100 sınır durumları).

Şimdi Kurultay'daki komutla derleyip testleri çalıştırıyorum:

Düzeltme tamam, tüm testler geçiyor.

## Yapılan değişiklikler

**1. Hata düzeltmesi — `src/siparis/Kalem.java` (tek satır):**

```java
return brut * (1 - indirimYuzde / 100.0);   // önceden: indirimYuzde / 100
```

`100` sabiti `100.0` yapıldı; artık bölme ondalıklı olduğu için %1–%99 arası tüm indirimler doğru uygulanıyor.

**2. Eklenen testler — `test/siparis/SiparisTest.java`:**

- `"3 books at 15% off (customer case)"` → müşterinin birebir örneği: Kitap 19,90 TL × 3, %15 indirim → **50,75 TL** bekliyor. Eski kodda bu test `FAIL` olurdu (59,70 üretirdi), yani bug'ı yakalıyor.
- `"half price line"` → %50 indirim sınırı ortası: Kalem 12,50 × 2, %50 → 12,50 TL.
- `"full discount"` → %100 sınır durumu: 19,90 × 1, %100 → 0,00 TL.

## Test sonucu

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   3 books at 15% off (customer case)
ok   half price line
ok   full discount
all tests passed
```

**6/6 test geçiyor.** Mevcut üç indirimsiz senaryo da bozulmadan çalışıyor, yani düzeltme geriye dönük uyumluluk bozmadı. Artık özetler hem indirimsiz hem indirimli siparişlerde müşterinin beklediği tutarı gösteriyor.