Bu, popüler açık kaynak Python paketi **humanize** (python-humanize/humanize) deposu. Hiçbir şeyi değiştirmedim; sadece analiz ettim.

## Ne işe yarıyor?
Makine-okur değerleri insan-okur metne çevirir: sayılar ("12.3 billion"), tarih/zaman ("3 minutes ago"), dosya boyutu ("1.0 MB") vb. 37 yerel ayara (Türkçe dahil) çevrilidir ve gettext üzerinden çalışma anında dil değiştirmeyi destekler. `pyproject.toml`'a göre Python >= 3.11, MIT lisansı, sürüm numarası git tag'lerinden gelir (hatch-vcs).

## Ana modüller (`src/humanize/`)
| Dosya | İçerik |
|---|---|
| `__init__.py` | Herkese açık API; `__lazy_modules__` ile modülleri tembel yükler |
| `time.py` | En büyük modül: `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta` (+ `Unit` enum'u ve iç yardımcılar) |
| `number.py` | `ordinal`, `intcomma`, `intword`, `apnumber`, `fractional`, `scientific`, `clamp`, `metric` |
| `filesize.py` | `naturalsize` (SI/binary/GNU biçimleri) |
| `lists.py` | `natural_list` ("a, b and c") |
| `i18n.py` | Yerelleştirme: `activate`/`deactivate`, gettext sarmalayıcıları, binlik/ondalık ayırıcıları |
| `locale/` | 37 dilin `.po`/`.mo` çeviri dosyaları (en son commit: Hindi eklendi) |

## Diğer önemli parçalar
- **tests/**: Modül başına test dosyaları + `test_benchmarks.py` (pytest, freezegun, pytest-benchmark)
- **docs/** + `mkdocs.yml` + `.readthedocs.yml`: MkDocs ile Read the Docs dokümantasyonu
- **scripts/**: `update-translations.sh` gibi çeviri çıkarma/derleme betikleri
- **Kalite araçları**: ruff (çok katı lint ayarları), strict mypy, tox, pre-commit; testler ayrıca doctest olarak da çalışıyor (`--doctest-modules`)