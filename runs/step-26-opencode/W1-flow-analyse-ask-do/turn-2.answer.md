İkisi de `timedelta`/saniyeyi metne çevirir ama amaçları farklı:

## `naturaldelta` (src/humanize/time.py:94) — "kaba/yaklaşık"

Tek bir birime **yuvarlar**, tek parçalı sonuç verir:

```pycon
>>> naturaldelta(timedelta(seconds=3633))
'an hour'
>>> naturaldelta(timedelta(days=730))
'2 years'
```

- Tek birim seçer, gerisini atar — hassasiyet yok, "fuzzy" (belirsiz) ifade hedefler
- `minimum_unit` sadece saniye/ms/µs olabilir (daha büyük birim desteklenmez)
- `naturaltime` ile farkı: tense ("ago") eklemez, sadece süre verir

## `precisedelta` (src/humanize/time.py:476) — "hassas"

Tüm bileşenleri **kaybetmeden** parçalara ayırır:

```pycon
>>> precisedelta(timedelta(seconds=3633, days=2, microseconds=123000))
'2 days, 1 hour and 33.12 seconds'
>>> precisedelta(delta, minimum_unit="microseconds")
'2 days, 1 hour, 33 seconds and 123 milliseconds'
>>> precisedelta(delta, suppress=["days"])
'49 hours and 33.12 seconds'
>>> precisedelta(delta, format="%0.4f")
'2 days, 1 hour and 33.1230 seconds'
```

- `minimum_unit` herhangi bir birim olabilir; gerektiğinde kesri olan birime otomatik yükselir
- `suppress` ile istemediğiniz birimleri gizleyip değeri diğer birimlere dağıtır
- `format` ile kesirli kısmı kontrol edersiniz

## Hangisi ne zaman?

| Durum | Fonksiyon |
|---|---|
| UI'da "3 minutes ago" tarzı samimi gösterim | `naturaldelta` / `naturaltime` |
| Süre yaklaşık yeterli, okunabilirlik önce | `naturaldelta` |
| Log, rapor, süre ölçümü — tam dağılım önemli | `precisedelta` |
| Belirli birimleri gizlemek veya kesir kontrolü gerekli | `precisedelta` |

Kural basit: insan arayüzü için `naturaldelta`, makine/rapor hassasiyeti için `precisedelta`.