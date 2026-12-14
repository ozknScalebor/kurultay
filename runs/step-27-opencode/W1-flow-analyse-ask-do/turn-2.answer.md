## Temel fark

**`naturaldelta`** (src/humanize/time.py:94) – **kaba/yaklaşık**, tek birimli çıktı. Değeri "anlamlı olan en yakın birime" yuvarlar:

```pycon
>>> naturaldelta(dt.timedelta(seconds=3633))
'1 hour'
>>> naturaldelta(dt.timedelta(days=365 + 60))
'1 year, 2 months'
```

**`precisedelta`** (src/humanize/time.py:476) – **kesin**, çok birimli çıktı. Süreyi hiç bilgi kaybetmeden yıl/ay/gün/saat/dakika/saniye'ye böler, kalanını minimum birimin kesirli kısmına yazar:

```pycon
>>> precisedelta(dt.timedelta(seconds=3633, days=2, microseconds=123000))
'2 days, 1 hour and 33.12 seconds'
```

## Parametre farklılıkları

| | `naturaldelta` | `precisedelta` |
|---|---|---|
| minimum birim | sadece saniye/ms/µs | mikrosaniyeye kadar herhangi bir birim (`"minutes"`, `"hours"` da olur) |
| birim bastırma | yok | `suppress=["days"]` → `'49 hours and 33.12 seconds'` (gün değeri saate aktarılır) |
| biçim | yok | `format="%0.4f"` ile kesirli kısım hassasiyeti |
| geçersiz girdi | değeri olduğu gibi döner | değeri olduğu gibi döner |

## Hangisi ne zaman?

- **`naturaldelta`**: UI/metinlerde "3 minutes ago" gibi tek kaba ifade yeterliyse. (`naturaltime` zaten bunun üstüne "ago/from now" kipi ekleyen sarmalayıcı.)
- **`precisedelta`**: sürenin tam bileşenleri önemliyse — kalan süre göstergeleri, raporlar, log satırları; ya da birimleri kendiniz kontrol etmek istiyorsanız (örn. dakikanın altını bastırıp sadece "49 hours" görmek).

Kısa kural: kullanıcıya hızlı fikir verirken `naturaldelta`, ölçüm/rapor sadıklığı gerektiğinde `precisedelta`.