Kaynak koddan doğrulayarak cevaplayayım — `time.py` içindeki iki fonksiyonu okuyorum.

Şimdi `precisedelta`'yı okuyorum.

Son kısmı da okuyayım — çıktının nasıl birleştirildiğini görmek için.

`src/humanize/time.py` kaynak kodundan doğrulandı. İşte fark:

# naturaldelta vs precisedelta

## Kısa özet

| | `naturaldelta` (time.py:94) | `precisedelta` (time.py:476) |
|---|---|---|
| **Yaklaşım** | "Fuzzy" — **tek bir** anlamlı birime yuvarlar | "Precise" — **birden çok birime** tam döküm |
| **Örnek** | `1001 s` → `'17 minutes'` | `1001 s` → `'16 minutes and 41 seconds'` |
| **Girdi** | `timedelta` veya saniye (int/float) | `timedelta` veya saniye (veya `None`) |
| **Amacı** | İnsana kabaca hissettirmek | Süreyi kesin olarak raporlamak |

## naturaldelta — "ne kadar zaman geçti?" hissi

En yakın mantıklı birime yuvarlanmış **tek bir birim** döner:

```pycon
>>> naturaldelta(dt.timedelta(seconds=1001))
'17 minutes'
>>> naturaldelta(dt.timedelta(milliseconds=4))
'a moment'
>>> naturaldelta(dt.timedelta(days=400))
'1 year, 1 month'
```

- `minimum_unit` yalnızca `"seconds"`, `"milliseconds"`, `"microseconds"` kabul eder; başka birim verirsen `ValueError` (time.py:106-110).
- `months=True` (varsayılan) 1 yıllık sınırda ayları kullanır (30.5 gün varsayımıyla); `months=False` gün sayar.
- Süre çok büyükse tek "X years"e iner; gevezelik yok.

## precisedelta — tam döküm + ayarlama kabiliyeti

Süreyi yıl → ay → gün → saat → dakika → saniye → ms → µs hiyerarşisinde **eksiksiz** parçalar ve virgül + "and" ile birleştirir:

```pycon
>>> delta = dt.timedelta(seconds=3633, days=2, microseconds=123000)
>>> precisedelta(delta)
'2 days, 1 hour and 33.12 seconds'
```

`naturaldelta`'da olmayan üç önemli parametresi var:

1. **`minimum_unit`** — tüm birimler serbest; fonksiyon hassasiyet kaybetmemek için birimi otomatik yükseltir:
   ```pycon
   >>> precisedelta(delta, minimum_unit="microseconds")
   '2 days, 1 hour, 33 seconds and 123 milliseconds'
   ```
2. **`suppress`** — istenen birimleri gizler, değeri üst birime taşır (yalnız precisedelta'da var):
   ```pycon
   >>> precisedelta(delta, suppress=['days'])
   '49 hours and 33.12 seconds'
   ```
3. **`format`** — en küçük birimin kesirli kısmını biçimler (`"%0.4f"` → `'33.1230 seconds'`; `"%d"` gibi kesen formatlar tam sayı döner).

Ayrıca yuvarlama taşmasını düzeltir (`59.9 min` → `1 hour`) ve değer çok küçükse `0.02 minutes` / `0 minutes` gibi min birimde sıfırlı sonuç verir.

## Hangi durumda hangisi?

- **UI'da "3 minutes ago" / "an hour ago" gösterimi** → `naturaldelta` (ya da tens ekleyen `naturaltime`). Kullanıcı kesir değil, fikir ister.
- **Süre raporu, log, istatistik, SLA çıktısı** → `precisedelta`. "1 hour, 2 minutes and 33.50 seconds" gibi tam döküm gerekir.
- **Günleri saatlere katma, saniyeleri gizleme** gibi birim manipülasyonu gerekirse → tek seçenek `precisedelta` (`suppress`).
- **ms/µs hassasiyet** gerekiyorsa → her ikisi de destekler, ama `naturaldelta` yine tek birime yuvarlar; parçalı gösterim için `precisedelta`.

Not: İkisi de gettext üzerinden yerelleştirilir (`tr_TR` dahil). `naturaldelta` ayrıca `naturaltime`'ın içini doldurur — tens ("ago"/"from now") orada eklenir, `naturaldelta`'da yoktur (docstring'de açıkça belirtilmiş).