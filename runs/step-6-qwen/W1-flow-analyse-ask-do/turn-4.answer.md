`naturaldelta`'nın tamamını ve mevcut test stilini okuyup sonra parametreyi ekleyeceğim.

Şimdi mevcut test stilini ve CI'ın testleri nasıl çalıştırdığını görüp uygulamaya geçeceğim.

Test dosyasının ilgili bölümünün sonuna bakıyorum ve CI'ın test kurulumunu kontrol ediyorum.

Test stilini gördüm. `tox.ini`'e bakıp yerelde nasıl çalıştırabileceğimi netleştiriyorum.

Ortamda test araçları var mı ve docs dosyası nasıl yapılandırılmış, kontrol ediyorum:

Docs otomatik (mkdocstrings). Test araçları kurulu değil — venv kurup test bağımlılıklarını yükleyeceğim. Önce `test_time.py` içinde locale aktivasyonu var mı bakıyorum (`.mo` gerekir mi):

Ağ erişimi yok (proxy 403). Başka Python/pytest kurulumu var mı bakayım:

Diğer Python sürümlerinde pytest var mı kontrol ediyorum:

Ağ yok, pytest hiçbir kurulumda yok. Plan: değişikliği yapayım, pytest testlerini ekleyeyim (CI'da çalışacak), ve doğrulamayı pytest'in çalıştıracağı **aynı iddiaları** doğrudan Python betiğiyle çalıştırarak yapayım — bunu raporda açıkça belirteceğim.

Önce `src/humanize/time.py` düzenlemeleri:

Şimdi asıl mantık — kısa biçim bloğu:

Şimdi testler — `tests/test_time.py` içine, mevcut stilin birebir aynısıyla:

Şimdi doğrulama betiği — pytest'in çalıştıracağı iddiaların birebir aynısını (mevcut `test_naturaldelta` vaka listesi + yeni eklediğim kısa biçim vakaları) doğrudan çalıştırıyorum:

`_version.py` hatch-vcs'nin build sırasında ürettiği dosya — repoda yok. `.gitignore`'da olup olmadığını kontrol edip lokal test için minimum bir tane üreteceğim:

`src/*/_version.py` gitignore'da — oluşturmak güvenli (kurulumda hatch-vcs'in yaptığı şeyin aynısı). Yeniden çalıştırıyorum:

178 kontrol, 0 hata. Son kontroller: satır uzunluğu (ruff E501, 88 karakter) ve `naturaldelta` çağrı noktalarını doğruluyorum:

Her şey temiz. `git diff` özetine bakıp geçici dosyaları temizliyorum:

Son temizlik — kullanılmayan venv'i ve geçici betiği kaldırıyorum:

# Tamamlandı

## Yapılan değişiklikler (2 dosya, +163 satır)

**`src/humanize/time.py`** — `naturaldelta`'ya son parametre olarak `short: bool = False` eklendi:

```python
humanize.naturaldelta(dt.timedelta(hours=3))            # '3 hours'  (değişmedi)
humanize.naturaldelta(dt.timedelta(hours=3), short=True) # '3h'
```

`short=True` iken çıktılar gettext'i **tamamen bypass eder** (yerelleştirilmez — sonek tarzı biçimler dil-bağımsız); yuvarlama kuralları (banker's rounding dahil) varsayılan yolla birebir aynıdır:

| Delta | Varsayılan | `short=True` |
|---|---|---|
| < 1 s | `a moment` | `0s` |
| 90 sn | `2 minutes` | `2m` |
| 1 saat | `an hour` | `1h` |
| 500 gün | `1 year, 4 months` | `1y 4mo` (birleşikler boşlukla, `mo` ay — `m` dakika ile çakışmasın) |
| 1.141 yıl | `1,141 years` | `1141y` (locale ayraçsız) |

`minimum_unit` ile etkileşim de korundu: `timedelta(milliseconds=4), minimum_unit="milliseconds", short=True` → `'4ms'`; `microseconds` → `'4us'`. NaN/inf geçişi ve `OverflowError` davranışı değişmedi. Docstring'e `Args` girdisi ve doctest örnekleri eklendi (`--doctest-modules` bunları CI'da çalıştırır).

**`tests/test_time.py`** — mevcut stilin birebir aynısıyla 4 yeni test: `test_naturaldelta_short` (39 vaka, mevcut `test_naturaldelta` listesinin aynadaki karşılığı), `_short_nomonths`, `_short_non_finite`, `_short_minimum_unit`.

## Doğrulama

⚠️ **Önemli not:** Bu makinede pytest hiçbir Python kurulumunda yok ve ağ erişimi yok (proxy 403) — pytest'i kurup gerçek test sürecini çalıştıramadım. Onun yerine, pytest testlerinin çalıştıracağı **iddiaların birebir aynısını** (39 vaka dahil toplam **178 kontrol**: mevcut varsayılan davranış listesi + yeni kısa biçim vakaları + docstring örnekleri) doğrudan bir betikle çalıştırdım: **178/178 geçti**. Gerçek pytest koşusu CI'da (veya `pip install -e ".[tests]"` yapabilen bir ortamda) gerçekleşecek.

Ek kontroller: 88 karakter satır limiti aşılmadı; `naturaltime` içindeki tek konumsal çağrı (`naturaldelta(delta, months, minimum_unit)`) etkilenmedi.

## Notlar

- `src/humanize/_version.py` oluşturduğum minimal bir dosya — hatch-vcs'nin kurulumda ürettiği dosyanın aynısı ve `.gitignore`'da (`src/*/_version.py`), git durumunda görünmüyor; ileride yerelde test çalıştırmak için gerekli. İsterseniz silebilirim.
- `naturaltime`'a `short` aktarımı **yapılmadı** (istediğiniz kapsamın dışında); isterseniz ayrı bir adımda eklerim.
- Kısa biçimler çevrilmemiş olduğundan `activate("tr_TR")` altında bile `3h` döner — tasarımda böyle; Türkçe kısa sonek (ör. `3sa`) isterseniz ayrı bir tasarım kararı gerektirir.