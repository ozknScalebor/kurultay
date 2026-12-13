Şimdi ana modülleri inceleyeyim:

Son olarak büyük modüllerdeki fonksiyon listesini ve test yapısını özetleyeyim:

## Analiz: `humanize` Python Kütüphanesi

Bu, PyPI'daki tanınmış **python-humanize** kütüphanesinin kaynak kodu (MIT lisanslı, Python ≥ 3.11). Amaç: makine değerlerini insan-okunur metne çevirmek — örn. `12345 → "12,345"`, `timedelta → "3 minutes ago"`, `1_000_000 → "1.0 MB"`. 30+ dile çevrilidir (Türkçe `tr_TR` dahil).

### Ana modüller (`src/humanize/`)

| Modül | İçerik |
|---|---|
| `__init__.py` | Ortak API; `__lazy_modules__` ile tembel import (import hızlandırma) |
| `time.py` (701 satır) | `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta`; iç `Unit` enum'u ve yuvarlama yardımcıları |
| `number.py` (614 satır) | `intcomma`, `intword`, `ordinal` (cinsiyet desteğiyle), `apnumber`, `fractional`, `scientific`, `clamp`, `metric`; üst simge (superscript) haritası |
| `filesize.py` | `naturalsize` — ondalık/ikili/GNU (`ls -sh`) dosya boyutu biçimleri |
| `lists.py` | `natural_list` — "a, b and c" biçiminde liste |
| `i18n.py` | gettext tabanlı çeviri altyapısı: `activate`/`deactivate` (thread-başına), `_gettext`/`_ngettext`/`_pgettext` yardımcıları, binlik/ondalık ayırıcı tabloları (Türkçe için `.` ve `,`) |

### Diğer önemli parçalar
- **`src/humanize/locale/`** — 34 dil için `.po` çeviri dosyaları (tr_TR, ru_RU, ja_JP, tlh/Klingon…); `scripts/update-translations.sh` ile derlenir
- **`tests/`** — pytest testleri: `test_time` (23), `test_i18n` (19), `test_benchmarks` (15), `test_number` (11), `test_filesize`, `test_lists`; doctest de çalışır (`--doctest-modules`)
- **Yapılandırma** — `pyproject.toml` (hatchling + hatch-vcs, ruff, strict mypy, pytest, coverage), `tox.ini`, `.pre-commit-config.yaml`, `mkdocs.yml` + `docs/` (Read the Docs)
- **CI** — `.github/workflows/`: test, lint, benchmark, release, docs vb.
- Son commit: `Add Hindi (hi_IN) locale (#546)` — aktif geliştirilen bir depo.

Hiçbir şeyi değiştirmedim; hazır olduğunuzda ne üzerinde çalışmak istediğinizi söyleyebilirsiniz.