Bu, **`humanize`** adlı bir Python kütüphanesidir (PyPI'da yayınlanan, MIT lisanslı, Hatch/hatchling ile paketlenmiş). Ne işe yaradığı: makine değerlerini insan okunur metne çevirir — örn. `12345 → "12,345"`, `timedelta(seconds=3600) → "an hour ago"`, `1_000_000 → "1.0 MB"`. 37 yerel ayara (Türkçe `tr_TR` dahil) çevrilidir.

## Ana modüller (`src/humanize/`)

| Modül | İçerik |
|---|---|
| `time.py` | `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta` — süre/tarih insanlaştırma |
| `number.py` | `intcomma`, `intword`, `ordinal`, `apnumber`, `fractional`, `scientific`, `clamp`, `metric` — sayı insanlaştırma |
| `filesize.py` | `naturalsize` — dosya boyutu (MB/KiB/GNU biçimleri) |
| `lists.py` | `natural_list` — `"1, 2 and 3"` biçiminde liste |
| `i18n.py` | `activate`/`deactivate` — gettext tabanlı yerelleştirme + `thousands_separator`/`decimal_separator` |
| `__init__.py` | Herkese açık API'yi toplar (`__all__`, lazy import listesi) |

## Diğer önemli dosyalar/dizinler

- `src/humanize/locale/` — 37 dilin `.po`/`.mo` gettext çeviri katalogları
- `tests/` — modüllere birebir karşılık gelen pytest testleri + `test_benchmarks.py` (pytest-benchmark/codspeed)
- `docs/` — Mkdocs (ReadTheDocs) belgeleri; `mkdocs.yml`, `.readthedocs.yml`
- `pyproject.toml` — paket ayarları; Python >= 3.11, ruff (katı lint), strict mypy, pytest `--doctest-modules` (yani docstring'lerdeki örnekler de test edilir)
- `scripts/update-translations.sh` — çeviri güncelleme akışı (`.pot` çıkar → `.po` birleştir → `.mo` derle)
- `tox.ini`, `.pre-commit-config.yaml`, `.github/` — test/lint ve CI otomasyonu

Hiçbir şeyi değiştirmedim; sadece okudum.