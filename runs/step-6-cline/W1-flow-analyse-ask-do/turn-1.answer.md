Projeyi analiz edeceğim. Önce dizin yapısına ve ana yapılandırma dosyalarına bakayım.

Bu, Python'un popüler `humanize` paketi. Şimdi ana modülleri ve dosyaları detaylı inceleyeyim.

Şimdi her modülün içindeki fonksiyonları hızlıca çıkarayım.

Resmi büyük ölçüde gördüm. Son olarak zaman modülünün genel fonksiyonlarını ve git durumunu kontrol edeyim.

Analiz tamamlandı. Hiçbir dosyayı değiştirmedim; yalnızca okuma yaptım (git working tree temiz).

# 📊 Proje Analizi: `humanize`

## Bu proje ne işe yarıyor?

Bu, **`python-humanize/humanize`** — PyPI'daki popüler **MIT lisanslı `humanize` Python paketinin kaynak kodu**. Amacı, makineye ait değerleri (sayılar, dosya boyutları, tarih/zaman, listeler) insanın okuyabileceği "samimi" metinlere dönüştürmek:

- `123455913` → `'123.5 million'`
- `1_000_000` bayt → `'1.0 MB'`
- `timedelta(seconds=3600)` → `'an hour ago'`
- `[1, 2, 3]` → `'1, 2, and 3'`
- Turkish dahil **35+ dile yerelleştirilmiş** (`tr_TR` çevirisi mevcut — `intword(1_200_000)` → `'1,2 milyon'`)

Teknik özellikler: saf Python, **çalışma zamanı bağımlılığı yok**, Python ≥3.11, tam tip ipuçlu (`py.typed`, mypy strict), lazy-import desteği (`__lazy_modules__` ile alt modüller ilk kullanımda yüklenir).

## 🧩 Ana modüller (`src/humanize/`)

| Modül | İçerik |
|---|---|
| **`__init__.py`** | Paket girişi; tüm genel API'yi re-export eder, `__lazy_modules__` tanımı |
| **`time.py`** (en büyük, ~22 KB) | `naturaldelta`, `naturaltime` ("3 minutes ago"), `naturalday` ("today"/"yesterday"), `naturaldate`, `precisedelta` ("2 days, 1 hour and 33.12 seconds") + `Unit` Enum'u |
| **`number.py`** (~18 KB) | `intcomma` (binlik ayırıcı), `intword` ("million"), `ordinal` (1st/2nd), `apnumber` ("four"), `fractional` ("1/3"), `scientific` ("3.00 x 10⁻¹"), `metric` (SI öneki), `clamp` |
| **`filesize.py`** | `naturalsize` — baytı `'1.0 MB'`, binary `'976.6 KiB'`, GNU `'976.6K'` formatına çevirir |
| **`i18n.py`** |gettext tabanlı yerelleştirme: `activate(locale, path)` / `deactivate()` (thread-local), `thousands_separator()`, `decimal_separator()`, iç `_gettext`/`_ngettext` yardımcıları |
| **`lists.py`** | `natural_list` — Oxford virgüllü liste formatlama |
| **`locale/`** | 36 dil için `LC_MESSAGES/humanize.po` çeviri dosyaları (`tr_TR`, `ru_RU`, `de_DE`, `hi_IN`, `tlh` (Klingon)…) |
| `py.typed` | PEP 561 tip işareti |

## 🗂️ Diğer dosyalar/altyapı

- **`tests/`** — modül başına test: `test_time.py`, `test_number.py`, `test_filesize.py`, `test_i18n.py`, `test_lists.py`, `test_benchmarks.py` (pytest + `freezegun` + `pytest-benchmark`; doctest'ler de `--doctest-modules` ile çalışır)
- **`docs/`** — MkDocs belgeleri (`index.md`, modül başına API sayfaları); Read the Docs'ta yayınlanır (`.readthedocs.yml`, `mkdocs.yml`)
- **`scripts/update-translations.sh`** — `.pot` çıkarımı, `.po` birleştirme, `.mo` derleme
- **`.github/workflows/`** — CI: `test.yml` (tox + uv ile çok Python sürümü: 3.11–3.16, PyPy, free-threaded), `lint.yml`, `docs.yml`, `benchmark.yml`, `release-drafter.yml`
- **Yapılandırma** — `pyproject.toml` (hatchling + hatch-vcs ile git tag'den dinamik sürüm; ruff, mypy strict, pytest, coverage ayarları), `tox.ini`, `.pre-commit-config.yaml`, `RELEASING.md`
- **`LICENCE`** — MIT

## 📌 Depo durumu

Git geçmişi **tek commit** (shallow clone): `4816b46 "Add Hindi (hi_IN) locale (#546)"` — yani upstream'in son eklenen Hindi çevirisi. Çalışma dizini **temiz**, hiçbir değişiklik yapılmadı.

Özetle: bu, dışa bağımlılığı olmayan, iyi test edilmiş, tam yerelleştirilmiş bir "sayı/tarih → insan dili" yardımcı kütüphanesi. Ne yapmak isterseniz (yeni özellik, hata düzeltme, test, çeviri) söyleyin, ona göre plan çıkarayım.