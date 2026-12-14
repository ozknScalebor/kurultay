Bu proje **`humanize`** — PyPI'da yayınlanan, Python için "insanlaştırma" (humanization) yardımcıları üreten popüler bir açık kaynak kütüphane (MIT lisanslı, python-humanize/humanize).

## Ne işe yarıyor?

Programatik değerleri insan-okunur metne çevirir. Örnekler:
- `naturaltime(delta)` → "3 minutes ago"
- `naturalsize(1234559)` → "1.2 MB"
- `intcomma(12345)` → "12,345"
- `ordinal(3)` → "3rd"
- `natural_list(["a","b","c"])` → "a, b and c"

34+ dile çevrilidir (Türkçe dahil: `src/humanize/locale/tr_TR/`).

## Ana modüller (`src/humanize/`)

| Dosya | İçerik |
|---|---|
| `__init__.py` | Paket girişi; tüm fonksiyonları dışa aktarır, lazy import kullanır |
| `time.py` | `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta` (701 satır) |
| `number.py` | `intcomma`, `intword`, `apnumber`, `ordinal`, `fractional`, `scientific`, `metric`, `clamp` (614 satır) |
| `filesize.py` | `naturalsize` — decimal/binary/GNU biçimlerinde dosya boyutu (111 satır) |
| `lists.py` | `natural_list` — listeyi doğal cümleye çevirir (40 satır) |
| `i18n.py` | gettext tabanlı çeviri altyapısı: `activate`, `deactivate`, binlik/ondalık ayraçları (213 satır) |
| `locale/` | 34+ dil için `.po` çeviri dosyaları |
| `py.typed` | Type-hint desteği işareti |

## Diğer önemli dosyalar

- **`tests/`** — Modül başına pytest dosyaları (`test_time.py`, `test_number.py`, ...) + `test_benchmarks.py` (pytest-benchmark/codspeed)
- **`docs/`** + `mkdocs.yml` — ReadTheDocs üzerinde MkDocs belgeleri
- **`pyproject.toml`** — hatchling + hatch-vcs ile paketleme; Python >=3.11; ruff, mypy strict, pytest ayarları
- **`tox.ini`**, **`.pre-commit-config.yaml`** — Test/lint otomasyonu
- **`.github/workflows/`** — CI: test, lint, benchmark, release, docs
- **`scripts/update-translations.sh`** — Çeviri güncelleme yardımcısı
- **`RELEASING.md`**, **`CONTRIBUTING.md`** — Sürim ve katkı süreçleri

Kısacası: harici bağımlılığı olmayan, tamamen tip ipuçlu, i18n destekli küçük ama olgun bir yardımcı kütüphane. Hiçbir şeyi değiştirmedim.