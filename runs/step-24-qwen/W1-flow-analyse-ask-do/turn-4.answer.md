İyi — planım: `naturaldelta`'ya `short: bool = False` ekleyip her dalda kısa form üretmek, mevcut davranışa dokunmamak, sonra `tests/test_time.py`'a ek testler yazmak. Önce dosyaların ilgili bölümlerini okuyayım.

Devam ediyorum: önce test dosyasının stiline bakıyorum (parametrize biçimi, importlar), sonra kodu yazacağım.

Test stili net (`"test_input, expected"` csv parametrize, `humanize.naturaldelta(...)` çağrıları). Son bir kontrol: `naturaltime`'ın `naturaldelta`'yı nasıl çağırdığına bakıyorum ki yeni parametre onu etkilemesin.

`naturaltime` pozisyonel `naturaldelta(delta, months, minimum_unit)` çağırıyor — yeni parametre varsayılan `False` olacağı için etkilenmez. Şimdi implementasyona geçiyorum.

**1. İmza ve docstring:**

**2. Kısa dallar — mikrosaniye/milisaniye/an:**

**3. Dakika/saat dalları:**

**4. `years == 0` dalı:**

**5. `years == 1` dalı ve son yıllar dalı:**

**6. Testler** — `test_naturaldelta_too_large_value_raises`'un ardından üç yeni test ekliyorum (kısa form, `months=False` kombinasyonu, `minimum_unit` kombinasyonu):

Son `assert`'in satır bölme biçimini ruff-format stiline çevireyim:

**7. Doğrulama** — bu ortamda pytest yok (memory'de kayıtlı), o yüzden test vakalarını aynadan alan geçici bir betikle doğrulayacağım. Önce `_version.py` stub'ı ve betik:

`freezegun` da kurulu değil — gereksiz import'ı kaldırıp tekrar çalıştırıyorum:

Üç yuvarlama-yukarı dalında mantık hatası yakaladı: `60 dakika = 1 saat`, `24 saat = 1 gün`, `12 ay = 1 yıl` durumlarında birim çarpanı yerine ham sayıyı (60h, 24d, 12y) basıyorum. `1` basmam gerekiyor:

Tüm 179 kontrol geçti. Hızlı bir derleme kontrolü yapıp geçici dosyaları temizliyorum:

Tamamlandı. Değişiklik tamamen ekleme yönlü — mevcut davranışa dokunulmadı (`git diff`: 2 dosya, 155 ekleme, 0 silme).

## Yapılan değişiklikler

**`src/humanize/time.py`** — `naturaldelta`'ya `short: bool = False` parametresi eklendi (`time.py:97`). Her dalda `short=True` iken kısaltılmış form döner:

| Uzun (`short=False`, varsayılan) | Kısa (`short=True`) |
|---|---|
| `'a moment'` | `'<1s'` |
| `'a second'` / `'30 seconds'` | `'1s'` / `'30s'` |
| `'a minute'` / `'59 minutes'` | `'1m'` / `'59m'` |
| `'an hour'` / `'3 hours'` | `'1h'` / `'3h'` |
| `'a day'` / `'9 days'` | `'1d'` / `'9d'` |
| `'a month'` / `'2 months'` | `'1mo'` / `'2mo'` |
| `'a year'` / `'27 years'` | `'1y'` / `'27y'` |
| `'1 year, 4 days'` | `'1y 4d'` |
| `'1 year, 4 months'` | `'1y 4mo'` |
| `'1,141 years'` | `'1,141y'` |

Tasarım notları:
- Yuvarlama-yukarı durumları uzun formla tutarlı: 59m30s → `'1h'`, 23h50m50s → `'1d'`, 364 gün → `'1y'` (60 dk/24 sa/12 ay birim çarpanıyla)
- `months=False`, `minimum_unit` ve negatif değer (abs) kombinasyonları destekleniyor; `naturaltime` pozisyonel çağırdığı için etkilenmez
- Kısa dizeler `_("%dh")`, `_("1y %dmo")` gibi gettext msgid'leri olarak işaretli — çevrilebilir; `.po` kataloglarına `scripts/update-translations.sh` ile eklenecek (bu ortamda gettext araçları olmadığı için kataloglara dokunmadım)
- Docstring'e `short` açıklaması ve doctest örnekleri eklendi

**`tests/test_time.py`** — mevcut stille üç yeni test: `test_naturaldelta_short` (34 vaka, uzun testlerin aynaları + negatifler), `test_naturaldelta_short_nomonths`, `test_naturaldelta_short_minimum_unit` (µs/ms birleşimleri).

## Doğrulama

Bu ortamda pytest kurulu değil ve PyPI erişimi kapalı olduğundan testleri gerçek pytest ile çalıştıramadım. Bunun yerine test vakalarını birebir aynalayan geçici bir betikle doğruladım (`py -3`, `src/` sys.path'e eklenerek, geçici `_version.py` stub ile):

- **179 kontrol geçti** — kısa formlar, varsayılan/`short=False` çıktısının değişmediği, `months=False`, `minimum_unit`, negatifler, `nan`/`inf`/`OverflowError` ve docstring örnekleri dahil
- Betik ilk çalışmada gerçek bir hata yakaladı: 60dk/24sa/12ay yuvarlama dallarında `'60h'`/`'24d'`/`'12y'` basılıyordu — `'1h'`/`'1d'`/`'1y'` olacak şekilde düzeltildi
- Geçici dosyalar (stub + betik) silindi; çalışma ağacında yalnızca iki kaynak dosyada değişiklik var

Not: `dateutil` kurulu olmadığı için modülün mevcut doctest bloğu atlandı; eklediğim üç docstring örneği ayrıca doğrudan doğrulandı.