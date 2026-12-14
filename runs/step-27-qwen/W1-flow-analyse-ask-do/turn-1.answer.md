Projeyi inceleyeceğim — önce README ve paket yapılandırmasını, sonra kaynak kod ağacını okuyacağım.

Paket yapısı net. Şimdi ana modüllerdeki fonksiyonları çıkarayım ve diğer bileşenlere (docs, scripts) bakayım.

Analiz tamamlandı — hiçbir dosya değiştirilmedi. İşte özet:

# humanize — Proje Analizi

## Ne işe yarıyor?
**humanize**, sayıları, tarih/saati, dosya boyutlarını ve listeleri "insan-okur" biçimlere çeviren bir Python kütüphanesi. Üretilen değer: PyPI'da yayınlanan, MIT lisanslı, olgun bir paket (Development Status: Production/Stable). Örnekler:

- `humanize.naturaltime(dt.timedelta(seconds=3600))` → `'an hour ago'`
- `humanize.intcomma(12345)` → `'12,345'`
- `humanize.naturalsize(1_000_000)` → `'1.0 MB'`
- `humanize.fractional(1/3)` → `'1/3'`

Öne çıkan özelliği **çok dillilik**: 37 locale çevirisi var (ar, bn_BD, ca_ES, … **tr_TR**, uk_UA, vi_VN, zh_CN, zh_HK …), gettext (.po/.mo) tabanlı çalışıyor. `tr_TR` aktifken `intcomma(1_234_567.89)` → `'1.234.567,89'` gibi sayı ayraçları da yerelleşiyor.

## Ana modüller (`src/humanize/`)

| Dosya | İçerik / dışa açılan API |
|---|---|
| `__init__.py` | Genel API; `__all__` içinde ~20 fonksiyon. Lazy `__lazy_modules__` mekanizması var |
| `number.py` | `ordinal`, `intcomma`, `intword`, `apnumber`, `fractional`, `scientific`, `clamp`, `metric` |
| `time.py` | `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta` + `Unit` enum'u |
| `filesize.py` | `naturalsize` (MB / KiB / GNU `-K` biçimleri) |
| `lists.py` | `natural_list` (`["a","b","c"]` → `"a, b and c"`) |
| `i18n.py` | `activate` / `deactivate`, gettext sarmalayıcıları (`_gettext`, `_ngettext`, `_pgettext`), `thousands_separator`, `decimal_separator` |
| `locale/*/LC_MESSAGES/humanize.po` | 37 dilin çeviri kaynakları (+ derlenmiş `.mo`) |
| `_version.py` | **Kaynakta yok** — `hatch-vcs` tarafından derleme anında git tag'inden üretilir |

## Testler (`tests/`)
Modüllerle birebir eşleşen: `test_number.py`, `test_time.py`, `test_filesize.py`, `test_lists.py`, `test_i18n.py` ve performans testleri için `test_benchmarks.py` (pytest-benchmark/codspeed).

## Altyapı ve yapılandırma

- **`pyproject.toml`** — Merkezi yapılandırma dosyası:
  - Derleme: `hatchling` + `hatch-vcs` (sürüm git etiketinden), Python `>=3.11` (3.11–3.16 hedefi)
  - Lint: `ruff` (Google docstring kuralı, `from __future__ import annotations` zorunlu)
  - Tip kontrolü: `mypy --strict`
  - Test: `pytest>=9`, `--doctest-modules` açık → **docstring örnekleri de test edilir**; test yolları hem `src` hem `tests`
- **`docs/`** — Mkdocs belgeleri (`index`, `number`, `time`, `filesize`, `lists`, `i18n`), Read the Docs'ta yayınlanıyor (`.readthedocs.yml`, `mkdocs.yml`)
- **`scripts/update-translations.sh`** — `humanize.pot` üretip tüm `.po` dosyalarına merge eden, `.mo` derleyen betik (gettext araçları ister)
- **Diğer**: `tox.ini`, `.pre-commit-config.yaml`, `.github/` altında CI ve issue şablonları

## Git durumu
`main` değil, **detached HEAD** (`4816b46` – "Add Hindi (hi_IN) locale (#546)"), çalışma ağacı temiz.

Kısacası: küçük, iyi test edilmiş, dokümante edilmiş bir yardımcı kütüphane; yeni bir iş için dokunulacak noktalar büyük olasılıkla `number.py` / `time.py` / `locale/tr_TR` çevrilерinden biri olacak. Ne üzerinde çalışmak istersiniz?