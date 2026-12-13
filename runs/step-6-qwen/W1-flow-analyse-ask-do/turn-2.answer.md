İkisinin gerçek davranışını kaynaktan doğrulayayım.

# `naturaldelta` vs `precisedelta`

İkisi de `timedelta` (veya saniye sayısı) alıp metin döndürür; fark **hedefleri**:

## `naturaldelta` — "yaklaşık ve kısa"

Tek ve **en anlamlı büyük birime yuvarlar**, geri kalanı atar. Amaç insan dilindeki belirsiz ifadeler: `"a moment"`, `"an hour"`, `"2 days"`, `"2 months"`.

- Parametreler: `months=True` (ay yuvarlaması için 30,5 gün kullanır) ve `minimum_unit` — ama **yalnızca** `seconds`/`milliseconds`/`microseconds` kabul eder, başka birim verirseniz `ValueError` atar.
- 1 saniyeden küçük süreler için `"a moment"` gibi fuzzy ifadeler kullanır.

```pycon
>>> naturaldelta(dt.timedelta(seconds=3633, days=2))
'2 days'          # saat kısmı tamamen atılır
>>> naturaldelta(dt.timedelta(seconds=1001))
'17 minutes'
>>> naturaldelta(dt.timedelta(milliseconds=4))
'a moment'
```

## `precisedelta` — "kesin ve çoklu birim"

Süreyi **birden fazla birime böler** ve tamamını gösterir. Amaç gerçek büyüklüğü doğru aktarmak.

```pycon
>>> delta = dt.timedelta(seconds=3633, days=2, microseconds=123000)
>>> precisedelta(delta)
'2 days, 1 hour and 33.12 seconds'
```

Üç ek kontrolü var:

| Parametre | Ne yapar | Örnek |
|---|---|---|
| `minimum_unit` | **Herhangi bir birim** olabilir (`minutes`, `hours` dahil) | `minimum_unit="microseconds"` → `'2 days, 1 hour, 33 seconds and 123 milliseconds'` |
| `suppress` | Belirtilen birimleri gizler, kalan birimleri yeniden hesaplar | `suppress=["days"]` → `'49 hours and 33.12 seconds'` |
| `format` | Kesirli kısmın biçimi (varsayılan `%0.2f`) | `format="%0.4f"` → `'2 days, 1 hour and 33.1230 seconds'` |

Küçük bir detay: `minimum_unit` verilen süreden büyükse değer yuvarlanıp gösterilir; süre çok küçükse `"0 minutes"` gibi sıfır döner. Ayrıca bastırılan birimlerin altındaki birimler otomatik olarak da bastırılır (`_suitable_minimum_unit` ile minimum birim yukarı ayarlanır).

## Hangi durumda hangisi?

**`naturaldelta` kullanın:**
- UI/metin arayüzlerinde "3 dakika önce" tarzı gösterimler (`naturaltime` zaten bunun üzerine zaman kipi — "ago"/"from now" — ekler; `naturaldelta` kipsiz halidir)
- Sohbet mesajları, "last seen", haber akışı gibi **yakınlık hissi** yeterli olan yerler
- Kısalık ve okunabilirlik öncelikli olduğunda

**`precisedelta` kullanın:**
- Rapor, log, SLA, zamanlayıcı çıktısı gibi **gerçek sürenin büyüklüğünün önemli** olduğu yerler ("2 gün, 1 saat ve 33 saniye" ≠ "2 gün")
- Birimleri kontrol etmek istediğinizde: dakikaya kadar göstermek, günleri bastırıp saatle ifade etmek, ondalık biçimini değiştirmek
- Milisaniye/mikrosaniye hassasiyeti gerektiğinde (`naturaldelta` bunu yapabilir ama tek birim olarak)

**Özet kural:** kullanıcıya "ne kadar önce/sonra" hissi vermek → `naturaldelta` (çoğunlukla `naturaltime` üzerinden); sürenin kendisini doğru ve eksiksiz ifade etmek → `precisedelta`.

Ayrıca ikisi de dönüştüremediği girdiyi (ör. `"NaN"`, `"inf"`) değiştirmeden döndürür; çok büyük sonlu değerlerde `OverflowError` fırlatır — hata davranışları aynı.