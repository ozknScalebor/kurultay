Kaynak koda bakıp iki fonksiyonun tam davranışını karşılaştırıyorum.

İkisi de `src/humanize/time.py` içinde ama amaçları farklı: **`naturaldelta` tek ve "yuvarlak/duyusal" bir ifade üretir; `precisedelta` süreyi tam bileşenlerine ayırır.**

## Temel fark

| | `naturaldelta` (~satır 82) | `precisedelta` (~satır 472) |
|---|---|---|
| **Amaç** | Kabaca "ne kadar zaman geçti" hissi | Sürenin kesin, tam dökümü |
| **Çıktı** | Tek birim, en yakın değere yuvarlanmış: `'2 days'` | Tüm birimler zinciri: `'2 days, 1 hour and 33.12 seconds'` |
| **Belirsiz ifadeler** | Var: `'a moment'`, `'a second'`, `'a minute'`, `'an hour'` | Yok; 0 bile `'0 seconds'` olarak yazılır |
| **`minimum_unit`** | Sadece `"seconds"`, `"milliseconds"`, `"microseconds"` (başka verilirse `ValueError`) | Tüm birimler (`"minutes"`, `"hours"`, `"days"`… dahil) |
| **Ekstra parametreler** | `months` (ay/yıl arası bulanıklık, 30.5 gün varsayımı) | `suppress` (birimleri gizle, değeri diğer birimlere yansıt), `format` (en küçük birimin kesir kısmı, varsayılan `"%0.2f"`) |
| **Dönüşüm hatası** | Çevrilemeyen değeri (`"NaN"`, string vb.) olduğu gibi döndürür | Aynı şekilde `str(value)` döndürür |

## Yan yana örnekler

```pycon
>>> import datetime as dt
>>> delta = dt.timedelta(seconds=3633, days=2, microseconds=123000)

>>> naturaldelta(delta)
'2 days'                                    # tek birim, geri kalanı yuvarlandı
>>> precisedelta(delta)
'2 days, 1 hour and 33.12 seconds'          # tam döküm

>>> naturaldelta(dt.timedelta(seconds=61))
'a minute'                                  # duyusal makale
>>> precisedelta(dt.timedelta(seconds=61))
'1 minute and 1 second'

>>> naturaldelta(1001)
'17 minutes'                                # 16.68 dk → yuvarlama
>>> precisedelta(1001)
'16 minutes and 41 seconds'

>>> naturaldelta(0)
'a moment'
>>> precisedelta(0)
'0 seconds'
```

`precisedelta`'nın `suppress` özelliği tek başına önemli bir kabiliyet: bir birimi gizlersiniz ama toplam süre değişmez, değer üstteki birime yansır:

```pycon
>>> precisedelta(delta, suppress=["days"])
'49 hours and 33.12 seconds'
```

`naturaldelta`'da böyle bir şey yok — o zaten tek birimle özetliyor.

## Hangisi ne zaman?

- **`naturaldelta`** (ya da üzerine zaman kipi ekleyen `naturaltime`): Arayüzlerde "3 minutes ago", "2 days ago" gibi *yaklaşık göreli zaman* göstermek için. İnsan gözü için tasarlanmış; kesinlik önemsiz, okunabilirlik önemli.
- **`precisedelta`**: Sürenin gerçek bileşenleri önemliyse — sayaçlar (countdown), iş süreçleri/SLA raporları, log analizi, "2 days, 1 hour and 33 seconds" gibi net süre gösterimi. Bir birimi atıp süreyi korumak istiyorsanız (`suppress`) veya alt birime inmek istiyorsanız (`minimum_unit="minutes"` gibi, `naturaldelta`'da desteklenmez) da tek seçenek bu.

Kısa kural: **kullanıcıya "ne kadar önce" diyecekseniz `naturaltime`/`naturaldelta`, süreyi doğru doğru rapor edecekseniz `precisedelta`.**