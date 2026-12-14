Şimdi kalan kısımları okuyup ortamı kontrol edeyim.

Ortam durumu: `time.py` saf ASCII; pytest ve freezegun bu makinede kurulu değil (kurulum yapmamaya dikkat ederek doğrulamayı kendi küçük betiğimle yapacağım). `docs/time.md` docstring'leri otomatik gömüyor (`::: humanize.time`), yani API belgeleri docstring'den geliyor.

Şimdi `naturaldelta`'ya `short` parametresini ekliyorum:

Şimdi testleri ekliyorum:

Yazdığım teste hatalı satırlar sızdı; düzeltiyorum:

Şimdi pytest kurulu olmadığı için (kurulum yapamam) geçici bir doğrulama betiğiyle hem varsayılan davranışın değişmediğini hem de yeni `short` çıktılarını test edeceğim:

`_version.py`, hatch-vcs tarafından üretilen gitignored bir dosya; repoda yok. Betiğimde repoya dokunmadan onu sahteleyeceğim:

7 hata da betiğimdeki kopyalama hataları (aylar `months=False` davranışı); uygulama doğru. Betiği düzeltip tekrar çalıştırıyorum:

Tüm kontroller geçti (100+ varsayılan davranış doğrulaması + yeni short vakaları). Şimdi diff'i gözden geçirip lint kontrolü yapayım:

Diff temiz; eklenen hiçbir satır 88 karakteri aşmıyor. Yardımcı betiği silip son durumu kontrol edeyim:

Tamamdır. Yapılan değişiklikler:

## `src/humanize/time.py` — `naturaldelta(value, months=True, minimum_unit="seconds", short=False)`

`short=True` iken aynı birim seçme mantığıyla kompakt semboller döner:

| Varsayılan | `short=True` |
|---|---|
| `"a moment"` | `"0s"` |
| `"a second"` / `"23 seconds"` | `"1s"` / `"23s"` |
| `"a minute"` / `"17 minutes"` | `"1m"` / `"17m"` |
| `"an hour"` / `"3 hours"` | `"1h"` / `"3h"` |
| `"a day"` / `"9 days"` | `"1d"` / `"9d"` |
| `"a month"` / `"2 months"` | `"1mo"` / `"2mo"` |
| `"1 year, 4 months"` | `"1y 4mo"` |
| `"1,141 years"` | `"1,141y"` |

Notlar:
- `minimum_unit` ile birlikte de çalışır: `("milliseconds", short=True)` → `"101ms"`, mikrosaniye → `"4µs"`.
- Short biçimler sembol tabanlı olduğu için bilinçli olarak **yerelleştirilmez** (gettext atlanır) — docstring'de belirtildi.
- Varsayılan davranış hiç değişmedi; her eski dönüşün hemen yanına `if short:` dalı eklendi, `naturaltime` ve diğer çağıranlar etkilenmedi.

## `tests/test_time.py` — 3 yeni test
- `test_naturaldelta_short`: 20 parametreli vaka, pozitif/negatif girdilerle
- `test_naturaldelta_short_months_false`: `months=False` kombinasyonu
- `test_naturaldelta_short_minimum_unit`: `minimum_unit` × `short` kombinasyonları (ms/µs dahil)

Doğrulama: bu makinede **pytest, freezegun, ruff, mypy kurulu değil** (kurulum yapmadım; isterseniz `pip install -e ".[tests]"` sonrası `pytest tests/test_time.py` ile resmi suite'i koşabilirsiniz). Onun yerine mevcut test dosyasındaki tüm `naturaldelta` beklemelerini yansıtan geçici bir betikle hem varsayılan davranışın birebir korunduğunu (~120 iddia, `FAILS: 0`) hem de tüm short çıktılarını doğruladım; betiği sildim. Eklenen hiçbir satır 88 karakteri aşmıyor; repoya yalnızca iki dosya dokunuldu.