İkisinin kaynak koduna bakıp net bir karşılaştırma yapayım.

Kısa bir doğrulama yapayım: aynı girdiyle ikisinin çıktısını yan yana gösterecek küçük bir çalıştırma (dosya oluşturmadan, sadece bellek içinde).

İkisi de `timedelta`/saniye sayısını okunur metne çevirir, ama temel felsefeleri farklı:

## Temel fark

| | `naturaldelta` | `precisedelta` |
|---|---|---|
| **Yaklaşım** | *Bulanık* — süreyi **en yakın tek birime** yuvarlar ("an hour", "2 days") | *Hassas* — süreyi **tüm bileşenlerine ayırıp** birleştirir |
| **Çıktı biçimi** | Tek birim: `"17 minutes"` | Çok bileşenli: `"2 days, 1 hour and 33.12 seconds"` |
| `minimum_unit` | Yalnız `seconds` / `milliseconds` / `microseconds` | Tüm birimler (`years`…`microseconds`) |
| Ekstra kontrol | `months` (ay bazlı bulanıklık aç/kapa) | `suppress` (istenen birimleri gizle, kalanları kaydırmadan göster) ve `format` (kesirli kısım biçimi, örn. `%0.4f`) |
| Kayıplı yuvarlama | Var (bilinçli) | Yok — hangi birimlerin gösterileceğine göre hassasiyet korunur |
| Tipik kullanım | `naturaltime`'ın motoru ("3 minutes ago") | Bağımsız, kesin süre gösterimi |

## Az önce çalıştırdığım canlı karşılaştırma

Aynı `timedelta(seconds=3633, days=2, microseconds=123000)` için:

```
naturaldelta : 2 days                                    ← 1 saat 33 saniye kaybolur
precisedelta : 2 days, 1 hour and 33.12 seconds          ← her şey görünür

3633 saniye:
naturaldelta : an hour                                   ← yuvarladı
precisedelta : 1 hour and 33 seconds
```

`precisedelta`'nın kontrol imkânları:

```
precisedelta(suppress=["days"])      → '49 hours and 33.12 seconds'   (gün gizlendi, saat devraldı)
precisedelta(format="%0.4f")         → '2 days, 1 hour and 33.1230 seconds'
precisedelta(timedelta(seconds=1),
             minimum_unit="minutes") → '0.02 minutes'                 (küçük değer kaybolmaz)
```

## Hangi durumda hangisi?

**`naturaldelta` kullan:**
- Arayüz metinleri, sohbet zaman damgaları, "x dakika önce" tarzı bildirimler — kullanıcı için *yakınlık hissi* yeterliyse. (Pratikte genelde `naturaltime` kullanılır; `naturaldelta` onun zam içermeyen halidir.)
- Kaba tahmin yeterli: 3633 saniyenin "an hour" olması sorun değilse.

**`precisedelta` kullan:**
- İşlem/job süreleri, log ve raporlar, ölçüm çıktıları — gerçek sürenin önemli olduğu yerlerde.
- Hangi birimlerin görüneceğini kontrol etmek istediğinde: örn. `"49 hours"` istiyorsanız `suppress=["days"]`.
- Milisaniye/mikrosaniye gibi alt birimlerin kaybolmaması gerekiyorsa.

Kural basit: **kullanıcıya "ne kadar önce" diyecekseniz `naturaldelta`/`naturaltime`, ne kadar sürdüğünü *doğru* söyleyecekseniz `precisedelta`.**

Detay: `naturaldelta` geçersiz girdiyi (saniyeye çevrilemeyen değer) olduğu gibi döndürür; `precisedelta` ise `None` veya çevrilemeyen değer için yine `str(value)` döndürür — yani ikisi de çökmek yerine ham değeri geçirmeyi tercih eder.