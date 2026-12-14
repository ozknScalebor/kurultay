İkisi de `timedelta` alır ama amaçları farklı:

## `naturaldelta` — kaba/yaklaşık, tek birim (src/humanize/time.py:94)

Süreyi **tek birime yuvarlayıp** kabaca ifade eder:

```pycon
>>> naturaldelta(timedelta(seconds=3633))
'1 hour'          # 3633 sn = 1 saat 33 dk, ama sadece "1 hour" der
>>> naturaldelta(timedelta(days=400))
'1 year, 1 month'
```

- Çıktı her zaman tek birim (ya da yıl+ay/ay+gün gibi iki bileşen); kalanlar atılır.
- `minimum_unit` yalnızca `seconds`/`milliseconds`/`microseconds` olabilir (time.py:140).
- `naturaltime` ("3 minutes ago") bu fonksiyonu kullanır — yani UI'daki "x önce" etiketlerinin temelidir.

## `precisedelta` — kesin, çok birimli döküm (src/humanize/time.py:476)

Süreyi **bileşenlerine ayırıp** hiçbir bilgi kaybetmeden yazar:

```pycon
>>> precisedelta(timedelta(seconds=3633, days=2))
'2 days, 1 hour and 33.12 seconds'
>>> precisedelta(delta, suppress=["days"])      # günleri saate çevirir
'49 hours and 33.12 seconds'
>>> precisedelta(delta, minimum_unit="microseconds")
'2 days, 1 hour, 33 seconds and 123 milliseconds'
```

- Tüm birimler (`microseconds` → `years`) `minimum_unit` olabilir.
- `suppress` ile istenmeyen birimleri gizleyip değeri üst birime taşıtır; `format` ile kesirli kısmın biçimini kontrol edersiniz (varsayılan `%0.2f`).

## Hangisi ne zaman?

| Durum | Kullanılacak |
|---|---|
- **UI metni, "3 dakika önce" gibi etiketler, kabaca yeterli** → `naturaldelta` / `naturaltime`
- **Log, rapor, iş süresi (elapsed time) gibi kesin döküm gereken yerler** → `precisedelta`
- "47 dakika"nın gerçekte 47dk 30sn olması umursanmıyorsa → `naturaldelta`
- Sürenin tam bileşenleri (gün + saat + saniye) görülsün, yuvarlama bilgi kaybettirmesin isteniyorsa → `precisedelta`

Kısacası: `naturaldelta` "insan algısına uygun tek tahmin", `precisedelta` "tam ölçümün okunabilir dökümü".