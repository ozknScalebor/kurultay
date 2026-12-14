Bu, iyi bilinen **`humanize`** Python kütüphanesinin kaynak deposu (python-humanize/humanize). Sayıları, süreleri, dosya boyutlarını insan okunabilir metne çevirir ("3 minutes ago", "1.0 MB", "123.5 million" gibi) ve 35+ dile çevrilidir (Türkçe dahil).

## Ana modüller (`src/humanize/`)

| Dosya | İçerik |
|---|---|
| `__init__.py` | Herkese açık API; `__lazy_modules__` ile tembel içe aktarma |
| `time.py` | `naturaltime`, `naturaldelta`, `naturalday`, `naturaldate`, `precisedelta` (13 fonksiyon) |
| `number.py` | `intcomma`, `intword`, `apnumber`, `ordinal`, `fractional`, `scientific`, `clamp`, `metric` (9 fonksiyon) |
| `filesize.py` | `naturalsize` (MB/KiB/GNU biçimleri) |
| `lists.py` | `natural_list` ("a, b and c") |
| `i18n.py` | `activate`/`deactivate`, gettext yardımcıları (`_ngettext`, `_pgettext`...), binlik/ondalık ayırıcılar (12 fonksiyon) |
| `locale/` | Her dil için `.po` çeviri dosyaları (`tr_TR` dahil) |

## Destekleyici kısımlar

- **`tests/`** – Modül başına pytest testleri (`test_time.py`, `test_number.py`, ...) + `test_benchmarks.py` ve i18n testleri
- **`docs/` + `mkdocs.yml` + `.readthedocs.yml`** – MkDocs ile API dokümantasyonu
- **`pyproject.toml`** – hatchling + hatch-vcs ile paketleme (sürüm git'ten), ruff + mypy (strict) ayarları, Python >= 3.11
- **`.github/workflows/`** – CI: test, lint, docs, benchmark, release iş akışları
- **`tox.ini`, `.pre-commit-config.yaml`** – Test/lint matrisi ve ön-commit kontrolleri
- **`scripts/update-translations.sh`** – Çevirileri güncelleme/derleme script'i

Kısacası: saf Python (harici bağımlılık yok), tam tip tanımlı (`py.typed`), gettext tabanlı çok dilli bir "insanlaştırma" aracı. Hiçbir şeyi değiştirmedim.