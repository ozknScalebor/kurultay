Şimdi ana modülleri kısaca inceleyeyim:

Analiz tamam – hiçbir şeyi değiştirmedim. İşte özet:

## Proje: `humanize` (python-humanize/humanize)

**Ne işe yarar:** Sayı, tarih/saat, dosya boyutu ve listeleri "insan okunur" biçime çeviren popüler bir Python kütüphanesi (MIT lisanslı, PyPI'da yayınlanıyor). Örnek: `12345 → "12,345"`, `timedelta → "3 minutes ago"`, `1_000_000 → "1.0 MB"`. 30'dan fazla dile yerelleştirilmiş (Türkçe dahil – `tr_TR` çevirisi var). Python ≥ 3.11 gerektiriyor, bağımlılığı yok.

## Ana modüller (`src\humanize\`)

| Dosya | İçerik |
|---|---|
| `__init__.py` | Genel API; alt modüllerden fonksiyonları dışa aktarıyor (`__all__`), lazy import desteği var |
| `time.py` (~700 satır, en büyük) | `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta` + iç yardımcılar (`Unit` enum'u vb.) |
| `number.py` | `ordinal`, `intcomma`, `intword`, `apnumber`, `fractional`, `scientific`, `clamp`, `metric` |
| `filesize.py` | `naturalsize` (MB/KiB/GNU biçimleri) |
| `lists.py` | `natural_list` (`["a", "b", "c"] → "a, b and c"`) |
| `i18n.py` | gettext tabanlı `activate`/`deactivate`, binlik/ondalık ayraç yönetimi; `locale\` altında 30+ dilin `.po` dosyaları |

## Diğer önemli dosyalar

- `tests\` – modül başına test dosyaları (`test_time.py`, `test_number.py`, ...) + `test_benchmarks.py` (pytest-benchmark)
- `docs\` + `mkdocs.yml` + `.readthedocs.yml` – MkDocs ile Read the Docs dokümantasyonu
- `scripts\update-translations.sh` – çeviri `.pot`/`.po` dosyalarını güncelleyip `.mo` derler
- `pyproject.toml` – hatchling + hatch-vcs (sürüm git'ten), ruff (katı lint ayarları), mypy `strict`, pytest (doctest dahil), coverage ayarları
- `tox.ini`, `.pre-commit-config.yaml`, `.github\workflows\` – CI/CD ve geliştirme araçları
- `src\humanize\_version.py` – hatch-vcs'in ürettiği sürüm dosyası

Yapı çok temiz: tek sorumluluklu küçük modüller, kapsamlı test ve i18n altyapısı. Ne üzerinde çalışmak istersiniz?