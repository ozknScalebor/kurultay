İkisi de `timedelta` (veya saniye sayısı) alır ama amaçları tamamen farklı: **`naturaldelta` "yaklaşık ve tek birimli", `precisedelta` "kesin ve çok birimli"** bir temsil üretir.

## `naturaldelta` — bulanık, tek birim

`src/humanize/time.py:94`. Süreyi **tek bir birime yuvarlayıp** insan hissine uygun bir ifade döndürür; özel yumuşak kelimeleri vardır (`"a moment"`, `"an hour"`, `"a day"`):

```python
>>> naturaldelta(dt.timedelta(seconds=3633, days=2, microseconds=123000))
'2 days'                # saatler/sn'ler tamamen atılır, tek birime yuvarlanır
>>> naturaldelta(dt.timedelta(seconds=90))
'2 minutes'             # round(90/60) → tek birim
>>> naturaldelta(dt.timedelta(milliseconds=4))
'a moment'              # < 1 saniye → bulanık ifade
```

Özellikleri:
- Dönüşüm 1 yılda 365 gün, 1 ayda 30.5 gün varsayımıyla yapılır (`months=True` iken ay/yıl arasında bulanık geçiş).
- `minimum_unit` yalnızca `seconds` / `milliseconds` / `microseconds` olabilir — daha büyük birim verilirse `ValueError` atar (`time.py:140-142`).
- Dönüştürülemez girdi (NaN, `"abc"` gibi) için istisna atmaz, değeri olduğu gibi döndürür.
- `naturaltime`'ın (`time.py:303`) arkasında bu fonksiyon var; "3 minutes ago" ifadesini üreten odur.

## `precisedelta` — kesin, çok birimli

`src/humanize/time.py:476`. Süreyi **hiçbir şey kaybetmeden birden çok birime** böler ve okunabilir bir liste döndürür:

```python
>>> delta = dt.timedelta(seconds=3633, days=2, microseconds=123000)
>>> precisedelta(delta)
'2 days, 1 hour and 33.12 seconds'
>>> precisedelta(delta, minimum_unit="microseconds")
'2 days, 1 hour, 33 seconds and 123 milliseconds'
>>> precisedelta(delta, suppress=["days"])       # günleri gizle, saate aktar
'49 hours and 33.12 seconds'
>>> precisedelta(delta, suppress=["days"], format="%0.4f")
'49 hours and 33.1230 seconds'
```

Özellikleri:
- `minimum_unit` **herhangi bir birim** olabilir (yıl → mikrosaniye); `minimum_unit="minutes"` verirsen `'0.02 minutes'` gibi kesirli değer de çıkar.
- `suppress`: istediğin birimleri gizler, kalan değer üstteki birime taşınır.
- `format`: en küçük birimin kesir kısmını printf-stili biçimler (`"%0.2f"` varsayılan).
- Yuvarlama sırasında taşıma desteği var: 59.9 dakika → "1 hour" olarak yükseltilir (`time.py:620-639`).

## Hangisi ne zaman?

| Durum | Kullan |
|---|---|
| Arayüzde "3 dakika önce" gibi zaman damgaları, sohbet/yorum listeleri, log özetleri — insanın *hissesine* yeter | `naturaldelta` (çoğu zaman üstünden `naturaltime`) |
| Süre *önemliyken*: iş/CI çalışma süreleri, SLA raporları, sayaç/geri sayım, benchmark çıktısı, "2 gün 1 saat 33 saniye sürdü" demek istediğinde | `precisedelta` |
| Milisaniye/mikrosaniye gibi küçük birimleri **görünür** kılmak | `naturaldelta`'da `minimum_unit="milliseconds"` mümkün ama yine tek birim döner; tam döküm için `precisedelta` |
| Belirli birimleri gizleme / biçimi kontrol etme | Sadece `precisedelta` destekliyor |

Kısa kural: **kullanıcıya "yaklaşık ne kadar önce" diyeceksen `naturaldelta`; ne kadar sürdüğünü doğru doğru bildireceksen `precisedelta`.** İkisi de çeviriye dahildir, yani yerel ayar aktifken çıktı yerelleşir (`"2 dakika önce"` vb.).