# humanize – Proje Analizi

## Ne işe yarıyor?
Bu, iyi bilinen **`humanize`** Python kütüphanesi (MIT lisanslı, PyPI'da yayımlanan bir paket). Amacı makineye ait değerleri insani, okunabilir metne çevirmek: örn. `12345 → "12,345"`, `timedelta(seconds=3600) → "an hour ago"`, `1_000_000 → "1.0 MB"`. 34+ dile yerelleştirilmiş (Türkçe `tr_TR` dahil) ve sıfır çalışma zamanı bağımlılığı olan, tamamen standart kütüphane kullanan bir paket. Python >= 3.11 gerektiriyor.

## Ana modüller (`src/humanize/`)
| Dosya | İçerik |
|---|---|
| `__init__.py` | Paket girişi; `__lazy_modules__` ile modülleri tembel yüklüyor, herkese açık API'yi `__all__` ile dışa aktarıyor |
| `time.py` | En büyük modül: `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta` + dahili `Unit` enum'u ve yardımcılar |
| `number.py` | `intcomma`, `intword`, `ordinal`, `apnumber`, `fractional`, `scientific`, `clamp`, `metric` |
| `filesize.py` | `naturalsize` (MB/KiB/GNU formatları) |
| `lists.py` | `natural_list` (`["a", "b", "c"] → "a, b and c"`) |
| `i18n.py` | gettext tabanlı yerelleştirme: `activate`/`deactivate`, binlik/ondalık ayraç desteği |
| `locale/` | 34+ dilin `.po` çeviri dosyaları (derlenmiş `.mo` build artifacts) |
| `_version.py` | hatch-vcs tarafından git etiketinden üretilen sürüm dosyası |

## Testler ve araçlar
- **`tests/`**: modül başına test dosyaları (`test_time`, `test_number`, `test_filesize`, `test_i18n`, `test_lists`) + `test_benchmarks.py` (pytest-benchmark/codspeed). Ayrıca doctest de çalışıyor (`--doctest-modules`).
- **`pyproject.toml`**: hatchling + hatch-vcs derleme; ruff, mypy (strict), pytest, coverage yapılandırması.
- **`tox.ini`**: `docs`, `lint`, `mypy`, py311–316 (+PyPy, free-threaded) ortamları; çeviriler `pybabel compile` ile derleniyor.
- **`docs/`**: mkdocs tabanlı belgeler, Read the Docs'ta yayımlanıyor (`.readthedocs.yml`).
- **`.github/workflows/`**: CI (test, lint, docs, benchmark, release-drafter).
- **`scripts/update-translations.sh`**: çeviri anahtarlarını `.pot`'a çıkarıp `.po` dosyalarına merge eden betik.

Hiçbir şeyi değiştirmedim; sadece okudum ve inceledim.