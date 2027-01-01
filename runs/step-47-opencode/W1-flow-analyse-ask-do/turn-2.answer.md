Kaynak koda bakıp net cevap vereyim.

İki fonksiyon da `src/humanize/time.py` içinde ve kaynak kodları farkı çok net gösteriyor:

## Temel fark

**`naturaldelta`** (time.py:94) — **yaklaşık, tek birimli** tahmin. Süreyi "en mantıklı tek birime" yuvarlar ve tek bir ifade döner. Amacı çabuk anlaşılır, konuşma diline uygun bir özet.

**`precisedelta`** (time.py:476) — **kesin, bileşik** gösterim. Süreyi hiçbir şey kaybetmeden birden fazla birimle parçalar: gün + saat + saniye hepsi birlikte gösterilir.

## Örneklerle karşılaştırma

Aynı girdi, iki çıktı (`timedelta(seconds=3633, days=2, microseconds=123000)`):

```pycon
>>> humanize.naturaldelta(delta)
'2 days'                                # en büyük mantıklı birime yuvarladı
>>> humanize.precisedelta(delta)
'2 days, 1 hour and 33.12 seconds'      # her şeyi korudu
```

Daha küçük örnekler:

| Girdi | `naturaldelta` | `precisedelta` |
|---|---|---|
| 1001 saniye | `'17 minutes'` | `'16 minutes and 41 seconds'` |
| 59 saniye | `'a minute'` | `'59 seconds'` |
| 4 milisaniye | `'a moment'` | `'4 milliseconds'` (min. birime göre) |

Gördüğünüz gibi `naturaldelta` 59 saniyeyi bile "bir dakika" diye yuvarlıyor ve 1 saniyenin altını "a moment" diye belirsizleştiriyor; `precisedelta` ise kayıpsız çalışıyor.

## Parametre farkları

| | `naturaldelta` | `precisedelta` |
|---|---|---|
| İmza | `(value, months=True, minimum_unit="seconds")` | `(value, minimum_unit="seconds", suppress=(), format="%0.2f")` |
| `minimum_unit` | Yalnız `seconds` / `milliseconds` / `microseconds` kabul eder (time.py:140, daha büyüğü `ValueError` fırlatır) | Herhangi bir birim: `minutes`, `hours`, `days`, `months`, `years` da olur |
| Birim gizleme | Yok | `suppress=["days"]` → günler gizlenir, değer diğer birimlere dağıtılır: `'49 hours and 33.12 seconds'` |
| Kesir biçimi | Yok (tam sayı birimler) | `format="%0.4f"` gibi: `'33.1230 seconds'` |
| Ay işlevi | `months=True` → yıl altı süreler aylara yuvarlanır (30.5 gün) | Yok; onun yerine `suppress` ile ince kontrol |

`precisedelta`'nın akıllı bir davranışı daha: `minimum_unit="microseconds"` deseniz bile en büyük kayıpsız birime otomatik yükselir (`'2 days, 1 hour, 33 seconds and 123 milliseconds'`). Süre minimum birimden bile küçükse sıfır yazar: `'0 minutes'`.

## Hangisi ne zaman?

**`naturaldelta` kullanın:**
- Kullanıcı arayüzü metinleri: "son görülme *3 saat önce*", sohbet zaman damgaları, bildirimler
- Sürenin *kabaca* ne olduğu yeterli her yer — insan gözü için "2 days" zaten yeterli bilgi
- Nitekim `naturaltime` ("3 hours ago") içeriğinde de bu fonksiyon çağrılıyor (time.py:303)

**`precisedelta` kullanın:**
- Rapor, log, panel (dashboard), hata ayıklama çıktısı gibi sürenin *tam* değerinın önemli olduğu yerler
- Süreyi belirli bir birim cinsinden göstermek istediğinizde (`suppress` ile günleri bastırıp toplam saati görmek gibi)
- Milisaniye/mikrosaniye hassasiyeti gerektiğinde — `naturaldelta` bunları "a moment" diye yutar

İkisi de gettext üzerinden yerelleştiriliyor, yani aktif locale'e göre Türkçe vb. çıktı verirler. Kısa kural: **insana hızlı özet → `naturaldelta`; makine/kayıt hassasiyeti → `precisedelta`.**