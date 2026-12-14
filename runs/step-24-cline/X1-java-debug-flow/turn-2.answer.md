Evet, bu örnek tam olarak bulduğum nedenle açıklanıyor — ama bunu doğrulayıp fix sonrası sonucun tam olarak kaç çıkacağını da göstermek için küçük bir hesap çalıştıracağım (yine yalnızca geçici klasörde, projeye dokunmadan). Önce rakamlar:

- İndirimsiz: 19,90 × 3 = **59,70 TL** → özette çıkan değer tam bu, yani sistem indirim hiç uygulamamış.
- İndirimli: 59,70 × 0,85 = **50,745 TL** → sizin beklediğiniz ~50,75.

`%15` için `15 / 100` tam sayı bölmesinde `0` olduğundan `1 - 0 = 1` kalıyor ve satır tam fiyat üzerinden hesaplanıyor. Şimdi canlı doğrulayayım:

Evet, bulduğum neden bu örneği birebir açıklıyor — ve canlı doğruladım. Projede yine hiçbir değişiklik yapmadım.

## Bu örnek neden bunu doğruluyor?

**Özette çıkan 59,70 TL = 19,90 × 3**, yani **indirimsiz tutarın ta kendisi**. Sistem `Kalem.java`'nın 26. satırındaki tam sayı bölmesi (`15 / 100` → `0`) yüzünden %15 indirimini hiç uygulamamış ve tam fiyatı hesaplamış:

| | Sonuç |
|---|---|
| Sizin beklediğiniz | 59,70 × 0,85 = 50,745 → **50,75 TL** |
| Özette çıkan | **59,70 TL** (indirim yok sayılmış) |

Demo çıktısı:

```
Mevcut kodda satır tutarı      : 59.699999999999996  → özette 59.70 TL
/100.0 düzeltmesiyle ham değer : 50.745
toplam() yuvarlamasıyla        : 50.75   ← beklediğiniz değerle aynı
--- Özet (mevcut kod) ---
Kitap        x3      59.70 TL
Toplam               59.70 TL
```

Yani tek satırlık düzeltme (`indirimYuzde / 100` → `indirimYuzde / 100.0`) uygulansa, `toplam()`'daki mevcut kuruş yuvarlamasıyla sonuç tam olarak beklediğiniz **50,75 TL** çıkıyor.

## "İndirimsiz siparişler doğru" da bu teoriyle uyumlu

Hata yalnızca **%1–99 arası indirimli** satırlarda etkili: `0 / 100` zaten `0` olduğu için indirimsiz satırlarda hesap fark etmiyor. Mevcut testlerin de tamamı indirimsiz senaryolar içerdiği için testler "geçiyor" görünüp bu hatayı yakalayamamış.

Durum özeti: kök neden net ve bu müşteri örneğiyle tutarlı. Düzeltmeyi ve indirimli satırlar için testi uygulamamı isterseniz hazırım.