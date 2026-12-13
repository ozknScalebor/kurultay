İki fonksiyonun kaynak koduna bakıp net cevap vereyim.

# `naturaldelta` vs `precisedelta`

İkisi de `timedelta` (veya saniye sayısı) alır, ama çıktı felsefeleri tamamen zıt.

## `naturaldelta` — *yaklaşık, tek birim*

`src/humanize/time.py:94`. Süreyi **tek ve "en mantıklı" birime yuvarlar**, gerisini atar:

```pycon
>>> import datetime as dt
>>> delta = dt.timedelta(seconds=3633, days=2, microseconds=123000)
>>> naturaldelta(delta)
'2 days'              # 1 saat 33 saniye tamamen yok oldu
>>> naturaldelta(dt.timedelta(seconds=5400))
'1 hour'              # (5400 sn ≈ 1.5 saat → tek birime yuvarlandı)
```

- Seçenekler az: `months=True/False`, `minimum_unit` (yalnızca `seconds`/`milliseconds`/`microseconds` olabilir).
- gerginlik (ago/hence) eklemez — onu `naturaltime` yapar; `naturaldelta` aslında onun zamansız çekirdeği.
- Çıktı insan konuşmasına göredir: `"a moment"`, `"a second"`, `"an hour"`, `"1 year, 2 months"`.

## `precisedelta` — *kesin, çoklu birim*

`src/humanize/time.py:476`. Süreyi **hiçbir bilgi kaybetmeden birimlere böler**; kalan son birime ondalıklı olarak yazılır:

```pycon
>>> precisedelta(delta)
'2 days, 1 hour and 33.12 seconds'
>>> precisedelta(delta, minimum_unit="microseconds")
'2 days, 1 hour, 33 seconds and 123 milliseconds'
>>> precisedelta(delta, suppress=["days"])            # günleri saate çevirir
'49 hours and 33.12 seconds'
>>> precisedelta(delta, suppress=["days"], format="%0.4f")
'49 hours and 33.1230 seconds'
```

- Kontrol çok daha geniş: `minimum_unit` tüm birimler olabilir; `suppress` ile istenmeyen birimler gizlenir ve değer üst birime taşınır; `format` ile kesir biçimi ayarlanır.
- Değer küçükse yuvarlamak yerine `0.02 minutes` gibi kesirli/küçük değer verir (çok küçükse `'0 minutes'`).

## Hangisi ne zaman?

| Durum | Kullan |
|---|---|
| Arayüz metni, "3 minutes ago" etiketleri, kaba süre bilgisi | `naturaldelta` (veya tense için `naturaltime`) |
| Log/rapor/net-work-time hesabı, kesin süre gösterimi | `precisedelta` |
| Süreyi tek birimde göstermek (ör. her şeyi saat olarak) | `precisedelta(suppress=[...])` |
| Sub-second hassasiyet göstermek | `precisedelta(minimum_unit="milliseconds"/"microseconds")` (naturaldelta'da bu var ama tek birimli, yuvarlamalı) |

Kısacası: **okunabilirlik > doğruluk** ise `naturaldelta`, **doğruluk > sadelik** ise `precisedelta`. Bir not: `precisedelta`'da ay = 30.5 gün, yıl = 365 gün kabul edilir (takvim-duyarlı değildir); `naturaldelta`'daki `months=False` ise ayları güne çevirir.