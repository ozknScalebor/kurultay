İkisi de `timedelta`/saniye alır ama çıktı felsefeleri tamamen zıt. Kaynak: `src/humanize/time.py:94` ve `src/humanize/time.py:476`.

## Fark

| | `naturaldelta` | `precisedelta` |
|---|---|---|
| Yaklaşım | **Kaba/yaklaşık** – tek birime yuvarlar | **Kesin** – süreyi birimlere bölüp tam temsil eder |
| Çıktıdaki birim sayısı | Hepsi tek birim ("17 minutes") | Birden çok birim + "and" ("2 days, 1 hour and 33.12 seconds") |
| `minimum_unit` | Yalnız `seconds` / `milliseconds` / `microseconds` | Tüm birimler (`years`'ten `microseconds`'a) |
| Ekstra kontrol | `months` (aylara yuvarlama) | `suppress` (birim gizle, kalanları kaydır) + `format` (ondalık biçimi) |
| Kesinlik | Süre kaybolur (3633 sn → "an hour") | Hiçbir şey kaybolmaz; değer hep aynı timedelta'yı ifade eder |

Aynı örnek süre (`2 gün 1 saat 33.12 saniye`) üzerinden:

```pycon
>>> delta = dt.timedelta(seconds=3633, days=2, microseconds=123000)
>>> humanize.naturaldelta(delta)
'2 days'
>>> humanize.precisedelta(delta)
'2 days, 1 hour and 33.12 seconds'
>>> humanize.precisedelta(delta, suppress=["days"])
'49 hours and 33.12 seconds'
```

Küçük değerlerde de: `naturaldelta(4 ms)` → `'a moment'`, ama `precisedelta` milisaniyeyi tam yazar.

## Hangisi ne zaman?

- **`naturaldelta`**: Okunabilirlik önce gelirken – "3 hours ago" akışları, "last updated 2 days ago", log özetleri. Kullanıcı için kaba büyüklük yeterliyse.
- **`precisedelta`**: Sürenin gerçek değeri önemliyse – süre ölçüm/benchmark sonuçları, ETA, kalan süre göstergeleri, faturalama/izleme kayıtları; ayrıca birimi kendin seçmek veya belirli birimleri (`suppress`) gizleyip tek birimde ("49 hours") göstermek istediğinde.

`naturaltime`'ın arkasında `naturaldelta` çalışıyor (`time.py:260`); "ago" eklemeyen kaba sürüm istiyorsanız `naturaldelta` doğru araç.