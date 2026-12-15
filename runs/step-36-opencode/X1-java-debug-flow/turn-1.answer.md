Nedeni buldum — sorun `src/siparis/Kalem.java:26` içindeki indirim hesabında:

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` bir `int`, dolayısıyla `indirimYuzde / 100` **tam sayı bölmesi** yapılıyor ve küsuratı atıyor:

- indirim %1–%99 ise `indirimYuzde / 100` → `0`, yani `1 - 0 = 1` → **tam fiyat tahsil ediliyor, indirim sessizce düşüyor** (ör. %20 indirimli 2×12,50 TL kalem = 25,00 TL gösteriliyor, 20,00 TL olması gerekirken).
- Yalnızca %0 ve %100 "doğru" çıkıyor; %100'de sonuç `brut * 0 = 0`.

Bu, "toplam bazen yanlış, özellikle indirimli ürünlerde" şikâyetiyle birebir örtüşüyor: indirimsiz siparişler hep doğru, indirimli olanlar yanlış (müşteri lehine değil, mağaza lehine fazla tahsilat).

Bunu testlerin yakalamamasının sebebi: `test/siparis/SiparisTest.java` hiç indirimli kalem içermiyor, tüm senaryolar indirimsiz.

İkincil bir not: `Siparis.toplam()` içindeki `Math.round(t * 100) / 100.0` (src/siparis/Siparis.java:28) tek seferlik yuvarlama olarak büyük sorun değil, ama para hesabı için `double` yerine `BigDecimal` kullanmak hem bu tür hataları hem de küsurat hatalarını kökten çözer.

Düzeltme çok küçük: `brut * (1 - indirimYuzde / 100.0)` veya `brut * (100 - indirimYuzde) / 100.0`. Henüz hiçbir şeyi değiştirmedim; istersen düzeltip indirimi de kapsayan testleri ekleyeyim.