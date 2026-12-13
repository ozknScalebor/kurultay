Sebebi buldum: `Kalem.tutar()` içindeki tamsayı bölmesi (src\siparis\Kalem.java:26):

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` ve `100` ikisi de `int` olduğu için `indirimYuzde / 100` tamsayı bölmesi yapar ve sonuç neredeyse her zaman **0** olur:

- %1–%99 indirimde: `1 - 0 = 1` → indirim hiç uygulanmaz, satır tutarı **brüt fiyat** olarak çıkar. Toplam da indirimsiz olur. Müşterilerin "indirimli üründe toplam yanlış" şikâyeti tam olarak bu.
- Sadece %100'de `1 - 1 = 0` → satır 0 TL olur; bu yüzden hata "bazen" fark ediliyor.

Doğrusu `indirimYuzde / 100.0` (veya `(double) indirimYuzde / 100`) olmalı.

İki not:
- Mevcut testlerde (test\siparis\SiparisTest.java) hiç indirimli kalem yok; bu yüzden testler yeşil ama hata üretimde — düzeltmeyle birlikte indirimli satır testi eklemek iyi olur.
- İkincil bir ayrıntı: `Siparis.ozet()` satırları 2 haneye yuvarlayıp gösterirken, `toplam()` yuvarlanmamış satır tutarlarını topluyor (src\siparis\Siparis.java:25-29). Çok kalemlide görüntülenen satır toplamı ile "Toplam" arasında 1 kuruş fark görünebilir — ana hata bu değil ama düzeltirken göz önünde tutulabilir.

Henüz hiçbir şeyi değiştirmedim; istersen düzeltip test ekleyeyim.