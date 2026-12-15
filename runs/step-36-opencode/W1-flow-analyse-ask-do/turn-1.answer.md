Analiz tamam – hiçbir şeyi değiştirmedim. Bu, PyPI'daki iyi bilinen **`humanize`** kütüphanesi (python-humanize/humanize). Amacı: sayıları, süreleri, dosya boyutlarını ve listeleri insan-okur string'lere çevirmek ("3 minutes ago", "1.0 MB", "12,345", "one, two and three" gibi). Saf Python, MIT lisansı, Python ≥ 3.11, hatchling + hatch-vcs ile paketleniyor.

## Ana modüller (`src/humanize/`)

| Dosya | İşlev | Önemli fonksiyonlar |
|---|---|---|
| `__init__.py` | Paket girişi; `__lazy_modules__` ile tembel import + genel API | tüm dışa açılan isimler |
| `time.py` | Zaman/süre insanlaştırma | `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta` |
| `number.py` | Sayı insanlaştırma | `intcomma`, `intword`, `ordinal`, `apnumber`, `fractional`, `scientific`, `clamp`, `metric` |
| `filesize.py` | Dosya boyutu (ondalık/ikili/GNU) | `naturalsize` |
| `lists.py` | Liste → doğal cümle | `natural_list` |
| `i18n.py` | gettext tabanlı çeviri; thread-local aktif dil; binlik/ondalık ayraç tabloları | `activate`, `deactivate`, `thousands_separator`, `decimal_separator` |
| `locale/` | ~34 dil için `.po` çeviri dosyaları (Türkçe dahil: `tr_TR`) | – |

## Destek dosyaları

- **`tests/`** – modül başına pytest testleri (`test_time.py`, `test_number.py`…) + `test_benchmarks.py` (pytest-benchmark/codspeed)
- **`docs/` + `mkdocs.yml` + `.readthedocs.yml`** – MkDocs belgeleri (Read the Docs)
- **`.github/workflows/`** – CI: `test.yml`, `lint.yml`, `docs.yml`, `release.yml`, `benchmark.yml`, release-drafter/label otomasyonları; Renovate bağımlılık güncelleme
- **`scripts/update-translations.sh`** – `.pot` üretip `.po` dosyalarına birleştirir, `.mo` derler
- **Kalite araçları** – `pyproject.toml` içinde ruff (kapsamlı lint seçkisi) ve strict mypy; `tox.ini`, `.pre-commit-config.yaml`, `.yamlfmt.yaml`

## Notlar

- Versiyon git etiketlerinden üretiliyor (`version.source = "vcs"`); `src/humanize/_version.py` derleme anında üretiliyor.
- Testler `--doctest-modules` ile docstring içindeki örnekleri de çalıştırıyor.
- README'deki kullanım örnekleri doctest olarak doğrulanıyor (tr_TR örneği bile var).