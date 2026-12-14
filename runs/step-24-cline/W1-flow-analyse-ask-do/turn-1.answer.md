Projeyi analiz edeceğim. Önce dizin yapısına ve ana dosyalara bakayım.

Bu tanıdık görünüyor — Python'un `humanize` kütüphanesi. Şimdi ana dosyaları okuyup detaylı analiz yapayım.

Şimdi ana modüllerdeki fonksiyonları inceleyeyim.

Son olarak `time.py` ve `filesize.py` içeriğine ve çeviri dosyalarına hızlıca bakayım.

Analiz için son bir doğrulama yapayım — kütüphaneyi çalıştırıp işlevini canlı olarak teyit edeyim (salt-okunur, hiçbir şeyi değiştirmiyor).

`_version.py` dosyası derleme sırasında hatch-vcs tarafından üretiliyor (repoda yok). Paketin ortamda kurulu olup olmadığına bakayım.

Analiz tamamlandı — hiçbir dosyayı değiştirmedim, sadece okuma ve salt-okunur komutlar kullandım. İşte bulgular:

# 📦 Proje: `humanize` (python-humanize)

## Ne işe yarar?

Bu, PyPI'da yayınlanan **`humanize`** Python kütüphanesinin kaynak kodu. Amacı: makineye ait değerleri (sayılar, dosya boyutları, tarih/saat, süreler, listeler) **insanların okuyabileceği doğal metinlere dönüştürmek**. Örnekler:

- `intcomma(12345)` → `'12,345'`
- `naturalsize(1_000_000)` → `'1.0 MB'`
- `naturaltime(dt.timedelta(seconds=3))` → `'3 seconds ago'`
- `naturaldelta(3633)` → `'an hour'`
- `fractional(1/3)` → `'1/3'`, `ordinal(3)` → `'3rd'`

Ayrıca **37 yerel ayara (locale) çevrilidir** — Türkçe (`tr_TR`) dahil (README'de listelenmiş; `intword(1_200_000)` → `'1,2 milyon'` gibi). MIT lisanslı, Python ≥ 3.11 gerektirir, sıfır çalışma-zamanı bağımlılığı var (yalnızca standart kütüphane).

## Dizin yapısı

```
humanize/
├── src/humanize/        # Asıl paket kodu (src-layout)
│   ├── __init__.py      # Paket girişi, tüm public API'yi yeniden dışa aktarır
│   ├── filesize.py      # Dosya boyutu insanlaştırma
│   ├── number.py        # Sayı insanlaştırma (en büyük modül
│   ├── time.py          # Tarih/saat/süre insanlaştırma
│   ├── lists.py         # Liste → doğal cümle
│   ├── i18n.py          # Çeviri altyapısı (gettext)
│   ├── locale/          # 37 locale dizini (.po kaynak çevirileri)
│   └── py.typed         # PEP 561 tip işareti
├── tests/               # pytest testleri (modül başına bir dosya)
├── docs/                # Mkdocs belgeleri (Read the Docs'ta yayınlıyor)
├── scripts/             # update-translations.sh (çeviri iş akışı)
├── .github/workflows/   # CI: test, lint, release, benchmark, docs...
├── pyproject.toml       # Paket + araç yapılandırması (hatchling, ruff, mypy)
├── tox.ini              # Test ortamları: docs, lint, mypy, py311-316, pypy3
└── mkdocs.yml, .pre-commit-config.yaml, .readthedocs.yml
```

## Ana modüller (`src/humanize/`)

| Modül | Görevi | Public fonksiyonlar |
|---|---|---|
| **`__init__.py`** | Paket girişi; `__all__` ile 18 fonksiyonu dışa aktarır. `__lazy_modules__` ile alt modülleri tembel yükler (import süresini kısaltmak için) | `__version__` |
| **`number.py`** (18 KB) | Sayı biçimlendirme | `ordinal`, `intcomma`, `intword`, `apnumber`, `fractional`, `scientific`, `clamp`, `metric`; iç: `_format_not_finite` (NaN/inf desteği) |
| **`time.py`** (22 KB) | Zaman insanlaştırma | `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta`; iç: `Unit` enum'ı (`@total_ordering` ile), `date_and_delta` |
| **`filesize.py`** (3 KB) | Bayt → okunabilir boyut | `naturalsize(value, binary=False, gnu=False, format="%.1f")` |
| **`lists.py`** (1 KB) | Liste → doğal metin | `natural_list(["a","b","c"])` → `'a, b and c'` |
| **`i18n.py`** (6 KB) | Çeviri merkezi: `gettext` sarmalayıcıları, **thread-local** locale ( `_CURRENT = local()` ), locale başına binlik/ondalık ayraç tabloları (ör. `tr_TR`: `.`/`,`), `en*` locale'lerde çeviri devre dışı | `activate`, `deactivate`, `decimal_separator`, `thousands_separator`; iç: `_gettext`, `_ngettext`, `_pgettext`, `*_noop` işaretleyicileri |

## Locale altyapısı

- `src/humanize/locale/` altında **37 dil dizini** var (`tr_TR`, `ru`, `de_DE`, `hi_IN`...).
- Her dizinde `LC_MESSAGES/humanize.po` (kaynak çeviri) var; derlenmiş `.mo` dosyaları **git'e eklenmiyor** (`.gitignore`'da `*.mo`), test/paketleme sırasında `pybabel compile` ile üretiliyor (tox'taki `compile-translations` ortamı).
- `scripts/update-translations.sh`: kaynak koddan `.pot` çıkarır → `.po` dosyalarıyla birleştirir → `.mo` derler.

## Testler ve kalite araçları

- **`tests/`**: `test_number.py`, `test_time.py` (en kapsamlısı), `test_filesize.py`, `test_i18n.py`, `test_lists.py`, `test_benchmarks.py` (pytest-codspeed benchmark'ları). Testlerde `freezegun` ile zaman dondurma kullanılıyor.
- **pytest** `--doctest-modules` ile çalışıyor: yani **docstring içindeki örnekler de test edilir**.
- **mypy `strict = true`**, **ruff** (geniş kural seti: pydocstyle-google, isort, pyupgrade...), **prek/pre-commit**.
- CI (`.github/workflows/`): `test.yml`, `lint.yml`, `benchmark.yml`, `release.yml`, `docs.yml`, release-drafter vs.

## Önemli notlar

1. **Bu ortamda paket kurulu değil.** Canlı doğrulama denemem (`import humanize`) `ModuleNotFoundError: No module named 'humanize._version'` ile başarısız oldu — bu bir hata değil: `_version.py` dosyası **hatch-vcs tarafından derleme anında git etiketinden üretilir** ve `.gitignore`'dadir. Çalıştırmak için `pip install -e .` yeterli olurdu, ama "hiçbir şeyi değiştirme" talimatınız olduğu için kurulum yapmadım.
2. Git deposu **shallow clone** (tek commit görünür: `4816b46 "Add Hindi (hi_IN) locale (#546)"`), çalışma ağacı **temiz** (değişiklik yok).
3. Kodda ilginç bir proje-konvansiyonu var: `TYPE_CHECKING = False` deseni (`typing.TYPE_CHECKING` import'u yasaklanmış) ve tüm modüllerde `from __future__ import annotations` zorunlu — bunlar `pyproject.toml`'daki ruff kurallarıyla dayatılmış.

İsterseniz bir sonraki adımda paketi editable kurup testleri/benchmark'ları çalıştırabilir ya da belirli bir modülü derinlemesine inceleyebilirim.