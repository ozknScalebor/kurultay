İkisi de `timedelta`/saniye alır ama çıktı felsefeleri tamamen farklı:

## `naturaldelta` (time.py:94) – "yaklaşık, tek birim"

En anlamlı **tek** birime yuvarlar, kesirli kısmı atar, belirsiz ifadeler kullanır:

```pycon
>>> naturaldelta(timedelta(seconds=3633, days=2))
'2 days'
>>> naturaldelta(timedelta(seconds=45))
'45 seconds'
>>> naturaldelta(timedelta(seconds=75))
'a minute'
>>> naturaldelta(timedelta(days=400))
'1 year, 1 month'
```

- Tek birim döner; `2 gün 1 saat` → sadece `"2 days"` (saat kaybolur)
- `"a moment"`, `"an hour"` gibi yumuşak ifadeler
- `minimum_unit` yalnızca `seconds`/`milliseconds`/`microseconds` olabilir (time.py:140)
- `naturaltime`'ın motoru da budur ("...ago" ekleyen)

## `precisedelta` (time.py:476) – "kesin, çoklu birim"

Hiçbir şeyi atmadan **tüm birimleri birleştirir**, kayıp olmaması için en küçük birimi kesirli gösterir:

```pycon
>>> precisedelta(timedelta(seconds=3633, days=2, microseconds=123000))
'2 days, 1 hour and 33.12 seconds'
>>> precisedelta(delta, minimum_unit="microseconds")
'2 days, 1 hour, 33 seconds and 123 milliseconds'
>>> precisedelta(delta, suppress=["days"])          # günü saate çevirir
'49 hours and 33.12 seconds'
>>> precisedelta(timedelta(seconds=1), minimum_unit="minutes")
'0.02 minutes'
```

- `minimum_unit` herhangi bir birim olabilir (`minutes`, `hours`, `days`... bile)
- `suppress` ile istediğiniz birimi gizleyip değeri üst birime yansıtır
- `format="%0.4f"` gibi biçim kontrolü (time.py:480)

## Hangisi ne zaman?

| Durum | Kullanılacak |
|---|---|
| UI'da "3 dakika önce", tweet/commit zamanları | `naturaltime` (içinde `naturaldelta` var) |
| Kaba, okunabilir süre: "yaklaşık 2 ay sürdü" | `naturaldelta` |
| Rapor/log/izleme çıktısı, tam süre: "2 gün, 1 saat ve 33.12 saniye" | `precisedelta` |
| Belirli bir birimde gösterim gerekiyorsa ("toplam 49.55 saat") | `precisedelta(suppress=...)` |

Kısacası: **kullanıcıya konuşur gibi** gösterirken `naturaldelta`, **ölçümü doğru şekilde** gösterirken `precisedelta`.