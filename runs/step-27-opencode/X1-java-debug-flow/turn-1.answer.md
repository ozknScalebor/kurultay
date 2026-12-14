Küçük bir doğrulama senaryosu çalıştırıp davranışı teyit edeyim (sadece temp klasöründe, projeye dokunmadan):

Doğrulandı. Geçici dosyaları temizleyeyim:

İnceledim, hiçbir şeyi değiştirmedim. Asıl neden şu:

## 1. Asıl hata: `Kalem.tutar()` içindeki tamsayı bölmesi (Kalem.java:26)

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` bir `int`, `100` de `int` olduğu için `indirimYuzde / 100` **tamsayı bölmesi** yapar ve 1–99 arası her indirimde sonuç `0` çıkar. Yani:

- `%20` indirim → `20 / 100 = 0` → tutar **tam fiyat** olur (indirim yok sayılır)
- Yalnızca `%100` doğru çalışır (`100 / 100 = 1` → 0 TL)

Canlı doğruladım: `Kalem 12.50 TL x2, %20 indirim` siparişinde özet **25.00 TL** gösteriyor (beklenen 20.00 TL). Müşterinin gördüğü tutar bu yüzden indirimden yüksek çıkıyor — mevcut testler indirim hiç test etmediği için bu kaçmış.

Düzeltme olacaksa `indirimYuzde / 100.0` (double bölmesi) gerekir; isterseniz onu sonra yaparım.

## 2. İkincil risk: `double` ile para ve kuruş yuvarlaması

- `toplam()` (Siparis.java:25-28) kalem tutarlarını ham double olarak topluyor, sadece sonunda bir kere yuvarlıyor. `ozet()` ise her kalemi `%8.2f` ile ayrı ayrı yuvarlayıp gösteriyor. Bu iki yöntem bazen 1 kuruş fark üretebilir: özet ekranda satırların toplamı ile "Toplam" satırı tutmayabilir.
- `Math.round(t * 100)` floating-point sınırında yanlış yöne yuvarlayabilir (örn. `2258.4999...`).

Bu ikisi daha küçük kuruş farkları yaratır; "özellikle indirimli ürünlerde" şikayetinin ana nedeni 1. maddedeki tamsayı bölmesi.