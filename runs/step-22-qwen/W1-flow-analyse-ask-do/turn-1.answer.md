Projeyi inceleyip ne yaptığını ve yapısını özetleyeceğim. Önce temel dosyalara bakıyorum.

Temel bilgileri aldım. Şimdi modüllerin içeriğine ve diğer dizinlere hızlıca bakıyorum.

# humanize — Proje Analizi

## Ne işe yarıyor?

Bu, yaygın kullanılan **python-humanize** kütüphanesinin kaynak kodu (PyPI'daki `humanize` paketi). Amacı: makine değerlerini (sayılar, zaman aralıkları, dosya boyutları) insan-okur formatta metne çevirmek — örn. `12345` → `'12,345'`, `timedelta(seconds=3600)` → `'an hour ago'`, `1_000_000` → `'1.0 MB'`. Tamamen yerelleştirilebilir; README'ye göre 34+ dil destekliyor (Türkçe dahil — `tr_TR` locale'i sayı ayraçlarını da uygular: `1.234.567,89`).

- **Lisans:** MIT · **Python:** >= 3.11 · **Durum:** Production/Stable
- **Yapımcı/back-end:** hatchling + hatch-vcs (sürüm Git tag'lerinden üretilir; `src/humanize/_version.py` build sırasında oluşur, working tree'de yoktur)

## Ana modüller (`src/humanize/`)

| Modül | İçerik |
|---|---|
| `__init__.py` | Kamu API'si: alt modüllerden ~20 fonksiyonu dışa aktarır (lazy import ile) |
| `number.py` | Sayı insanlaştırma: `ordinal`, `intcomma`, `intword`, `apnumber`, `fractional`, `scientific`, `clamp`, `metric` |
| `time.py` | Zaman insanlaştırma: `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta` (+ `Unit` enum'u ve iç bölme/yuvarlama yardımcıları) |
| `filesize.py` | `naturalsize` — bayt → `'1.0 MB'`, `'976.6 KiB'`, GNU kısa format |
| `lists.py` | `natural_list` — `['a', 'b', 'c']` → `'a, b and c'` |
| `i18n.py` | gettext tabanlı yerelleştirme: `activate`/`deactivate`, `thousands_separator`/`decimal_separator`, `_ngettext` vb. iç çeviri yardımcıları |

Locale katalogları `src/humanize/locale/<dil>/LC_MESSAGES/humanize.po` (ve derlenmiş `.mo`) olarak durur.

## Destekleyici dosyalar

- **`tests/`** — modül başına pytest dosyaları (`test_number.py`, `test_time.py`, `test_filesize.py`, `test_i18n.py`, `test_lists.py`, `test_benchmarks.py`). `pyproject.toml`'da `--doctest-modules` açık, yani README/docstring örnekleri de test edilir.
- **`docs/` + `mkdocs.yml` + `.readthedocs.yml`** — Read the Docs üzerinde API dokümantasyonu.
- **`scripts/update-translations.sh`** — çeviri string'lerini `.pot`'a çıkarıp `.po` dosyalarına merge eden, `.mo` derleyen script.
- **Kalite araçları:** `tox.ini`, `.pre-commit-config.yaml`, ruff (katı lint seti), mypy `strict = true`, pytest-cov/benchmark/codspeed.

## Mevcut çalışma durumu

Depo detached HEAD'de (son commit: `4816b46 "Add Hindi (hi_IN) locale (#546)"`) ve **kaydedilmemiş iki değişiklik var**: `src/humanize/number.py` ve `tests/test_number.py` değiştirilmiş durumda. Henüz hiçbir şeye dokunmadım; bu değişikliklerin ne olduğunu da istersen inceleyebilirim.