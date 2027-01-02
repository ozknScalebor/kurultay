Hiçbir şey değiştirmedim; işte cevabı:

## Siparis.toplam() toplamı nasıl buluyor?

`src/siparis/Siparis.java` içindeki `toplam()` (satır 25-29) üç adımda çalışıyor:

1. **Kalem tutarlarını toplar:** `kalemler` listesindeki her `Kalem` için `k.tutar()` çağırıp sonucu `t` değişkenine ekler.

2. **Kalem tutarı (`Kalem.tutar()`):** Ürünün birim fiyatı ile adeti çarpıp indirim yüzdesini uygular:
   ```java
   double brut = urun.birimFiyat() * adet;
   return brut * (1 - indirimYuzde / 100);
   ```
   Yani kalem tutarı = birimFiyat × adet × (1 − indirim/100).

3. **İki haneye (kuruşa) yuvarlar:** Biriken `t`'yi `Math.round(t * 100) / 100.0` ile iki ondalıklı hale getirir ve döndürür.

Özetle: **toplam = Σ (birimFiyat × adet × (1 − indirimYüzde/100))**, en sonda iki haneye yuvarlanır. Yuvarlama yalnızca toplamın sonunda yapılır; ara toplamlar tam hassasiyetle toplanır (bu yüzden çok kalemli siparişlerde kalem kalem yuvarlayıp toplamakla küçük farklılıklar çıkabilir).

Ayrıca notunu aldım: bu konuşmada ekleyeceğim her yeni metodun adı `hesapla` ile başlayacak.