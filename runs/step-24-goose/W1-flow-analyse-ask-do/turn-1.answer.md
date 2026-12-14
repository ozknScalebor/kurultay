Bu, iyi bilinen **humanize** Python kütüphanesine benziyor. Detayları doğrulayayım:

Ana modüllerin içindeki fonksiyonlara hızlıca bakayım:

# Proje Analizi: `humanize`

Hiçbir değişiklik yapmadım; yalnızca okuma/analiz yaptım.

## Ne işe yarıyor?

Bu, iyi bilinen açık kaynak **`humanize`** Python kütüphanesi (python-humanize/humanize). Amacı: makineye yönelik değerleri (sayılar, tarihler, süreler, dosya boyutları, listeler) insan-okur "samimi" metne dönüştürmek. Örnekler:

- `naturalsize(3000000)` → `'3.0 MB'`
- `naturaltime(t - 1 saat)` → `'an hour ago'`
- `intword(123455913)` → `'123.5 million'`
- `intcomma(12345)` → `'12,345'`

MIT lisanslı, PyPI'da yayınlanıyor; Python ≥ 3.11 gerektiriyor. **35+ dile yerelleştirilmiş** (Türkçe dahil — `tr_TR`) ve gettext tabanlı çalışma zamanı dil değişimi destekliyor (`i18n.activate("ru_RU")` gibi).

## Ana modüller (`src/humanize/`)

| Dosya | Satır | İçerik |
|---|---|---|
| `__init__.py` | 58 | Paket girişi; tüm public API'yi toplar ve dışa aktarır (`__all__`, lazy import kullanıyor) |
| `time.py` | 701 | En büyük modül. `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta` + dahili `Unit` enum'u |
| `number.py` | 614 | `intcomma`, `intword`, `ordinal`, `apnumber`, `fractional`, `scientific`, `clamp`, `metric` |
| `i18n.py` | 213 | gettext altyapısı: `activate`/`deactivate`, `_gettext`/`_ngettext`/`_pgettext`, binlik ve ondalık ayırıcı fonksiyonları (`thousands_separator`, `decimal_separator`) |
| `filesize.py` | 111 | `naturalsize` — byte → insan-okur boyut (ondalık/onlu/GNU modları) |
| `lists.py` | 40 | `natural_list` — `["a","b","c"]` → `'a, b and c'` |
| `locale/` | — | 36 dil için `LC_MESSAGES/humanize.po` ve derlenmiş `.mo` çeviri katalogları (ar, bn, tr_TR, ru_RU, ja, tlh/Klingon…) |

## Testler (`tests/`)

- `test_time.py` (884 satır — en büyük), `test_i18n.py`, `test_number.py`, `test_filesize.py`, `test_lists.py`, `test_benchmarks.py`
- Doctest'ler de çalıştırılıyor (`--doctest-modules`, hem `src` hem `tests` test yolu)
- Araçlar: pytest ≥9, freezegun (zaman dondurma), pytest-benchmark/codspeed, pytest-cov

## Diğer önemli dosyalar

- **`pyproject.toml`** — Hatchling + hatch-vcs ile paketleme (sürüm git tag'inden geliyor), çok sıkı ruff ve mypy (strict) ayarları
- **`README.md`** — zengin kullanım örnekleri (aynı zamanda doctest olarak test edilir)
- **`docs/`** — MkDocs belgeleri (`index.md`, `time.md`, `number.md` vb.), Read the Docs'ta yayınlanıyor
- **`scripts/update-translations.sh`** — çeviri akışı: kaynak koddan `humanize.pot` üretir, `.po` dosyalarına birleştirir, `.mo` derler
- **`tox.ini`, `.pre-commit-config.yaml`, `.github/`** — CI ve kod kalitesi altyapısı

## Özet mimari

Kütüphane çekirdeği küçük ve modüler: her dosya tek bir "humanizasyon" alanını (zaman / sayı / boyut / liste) kapsıyor; hepsi `i18n.py`'deki gettext katmanı üzerinden çeviri yapıyor. `__init__.py` lazy import ile sadece kullanılan modülü yükleyerek içe aktarma maliyetini düşürüyor.

Hazır olduğunuzda neyi değiştirmek istediğinizi söyleyin, ona göre devam ederim.