Şimdi gövde dalları — önce alt saniye bloğu:

Şimdi testler — `tests\test_time.py:163`'e, `naturaltime` testlerinden önce:

Ortamda pytest yok ve pip ağ erişimi kapalı (proxy 403). `sys.modules` hilesiyle harici bağımlılık olmadan mantığı doğrulayayım:

Mantık doğrulandı: 33 kısa-format durumu + 4 `months=False` durumu + 17 varsayılan-davranış regresyonu → 0 hata. Lint/tip araçlarını da deneyeyim:

Diff'te benim değiştirmediğim `number.py` ve `test_number.py` değişiklikleri görünüyor — kontrol edeyim:

Tamamlandı. `naturaldelta(..., short=True)` eklendi.

## Değişiklikler

**`src\humanize\time.py`** — `short: bool = False` parametresi (imza sonunda, varsayılan davranış birebir aynı) + tüm dönüş dallarında kısa form + docstring'e `Args` ve doctest örneği:

| Uzun | Kısa |
|---|---|
| `a moment` | `now` |
| `a second` / `30 seconds` | `1s` / `30s` |
| `a minute` / `2 minutes` | `1m` / `2m` |
| `an hour` / `3 hours` | `1h` / `3h` |
| `a day` / `9 days` | `1d` / `9d` |
| `a month` / `2 months` | `1mo` / `2mo` (dakika `m` ile karışmasın) |
| `a year` / `1,141 years` | `1y` / `1,141y` |
| `1 year, 4 months` | `1y 4mo` |
| `4 milliseconds` / `13 microseconds` | `4ms` / `13us` (`minimum_unit` ile) |

**`tests\test_time.py`** — 4 yeni test: `test_naturaldelta_short` (24 durum + negatif), `test_naturaldelta_short_nomonths`, `test_naturaldelta_short_with_minimum_unit`, `test_naturaldelta_short_default_off`.

## Doğrulama

Ortamda pytest/ruff/mypy yok ve pip ağ erişimi kapalı (proxy 403). Bunun yerine bağımsız bir betikle doğruladım: 33 kısa-format durumu + `months=False` + doctest örnekleri + **17 uzun-format regresyonu** (varsayılan çıktıların tamamı değişmedi) — 0 hata, sözdizimi derleme kontrolü de temiz. Ortamda pytest oluşunca `pytest tests/test_time.py` ile teyit edin.

## Bir not

Çalışma ağacında benim dokunmadığım, **hazırda bekleyen** değişiklikler vardı: `intword` için de aynı desende bir `short` parametresi (`number.py` + `test_number.py`, örn. `1.2M`, `1.2B`). Çakışma yok; ikisi birlikte sorunsuz import ediliyor. Ayrıca kısa sonekler gettext'e bağlı değil (yerelleştirilmez) — bunu docstring'de belirttim; dilerseniz `pgettext` bağlamıyla çevrilebilir hale getirebiliriz.