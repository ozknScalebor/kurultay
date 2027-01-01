Projeyi incelemeye başlıyorum. Önce genel yapıya bakayım.

Bu bir Python projesi. Detaylara bakalım.

Şimdi ana modüllere ve yapılandırma dosyalarına göz atayım.

Son birkaç detaya bakayım.

İncelemem tamam — hiçbir değişiklik yapmadım, sadece okuma yaptım. İşte analiz:

# humanize — Proje Analizi

## Ne işe yarıyor?

Bu, PyPI'daki tanınmış **`humanize`** paketinin kaynak kodu (MIT lisanslı, CPython + PyPy destekli). Amacı makineye ait değerleri "insan okunur" ifadelere çevirmek:

- `123455913` → `'123.5 million'`
- `timedelta(seconds=3600)` → `'an hour ago'`
- `1_000_000` (byte) → `'1.0 MB'`
- `1/3` → `'1/3'`

Öne çıkan özelliği **yoğun yerelleştirme (i18n)**: 37 locale (Türkçe `tr_TR`, Rusça, Klingon dahil). `humanize.i18n.activate("ru_RU")` gibi çağrıyla çıktılar o dile çevriliyor; sayı ayraçları da locale'e göre değişiyor (`intcomma(1_234_567.89)` → tr_TR ile `'1.234.567,89'`).

## Ana modüller (`src/humanize/`)

| Dosya | İçerik |
|---|---|
| `__init__.py` | Paketin yüzü; alt modüllerden ~20 fonksiyonu dışa aktarıyor (`__all__`). `__lazy_modules__` ile tembel (lazy) import kullanıyor — `humanize._version` henüz üretilmemiş (hatch-vcs derleme anında üretiyor) |
| `time.py` (701 satır) | En büyük modül. `naturaldelta`, `naturaltime` ("3 minutes ago"), `naturalday`, `naturaldate`, `precisedelta` ("2 days, 1 hour and 33.12 seconds"). `Unit` enum'u ve yardımcı iç fonksiyonlar |
| `number.py` (614 satır) | `ordinal` (1st/2nd), `intcomma`, `intword`, `apnumber` ("four"), `fractional`, `scientific` (üst simgeli `3.00 x 10⁻¹`), `clamp`, `metric`. Sonlu olmayan değerler (`NaN`, `inf`) için `_format_not_finite` koruması |
| `filesize.py` (111 satır) | Tek fonksiyon: `naturalsize` — SI (`MB`), binary (`KiB`) ve GNU (`K`) biçimleri |
| `lists.py` (40 satır) | `natural_list`: `["a", "b", "c"]` → `'a, b and c'` |
| `i18n.py` (213 satır) | `activate`/`deactivate`, gettext sarmalayıcıları (`_gettext`, `_ngettext`, `_pgettext`), ayraç fonksiyonları `thousands_separator` / `decimal_separator` |
| `locale/<dil>/LC_MESSAGES/` | 37 dil için gettext `.po` dosyaları. `.mo` derlenmiş dosyalar depoda yok — `scripts/update-translations.sh` veya tox'un `compile-translations` adımı üretiyor |

## Testler (`tests/`)

Modüllerle birebir eşleşen pytest dosyaları: `test_time.py` (884 satır, en büyüğü), `test_i18n.py`, `test_number.py`, `test_filesize.py`, `test_lists.py` ve `pytest-benchmark`/codspeed için `test_benchmarks.py`. Zamanla ilgili testler muhtemelen `freezegun` kullanıyor.

## Araçlar ve altyapı

- **Paketleme:** `pyproject.toml` + hatchling, sürüm git etiketlerinden geliyor (`hatch-vcs`). Python ≥ 3.11.
- **Kalite:** `tox.ini` (docs, lint, mypy, py311–316, PyPy, freethreaded py314t ortamları); ruff + black + pre-commit; **mypy strict**; pytest doctest çalıştırıyor (`--doctest-modules`) — README'deki örnekler gibi docstring'ler de test ediliyor.
- **Dokümantasyon:** MkDocs (`mkdocs.yml`), Read the Docs'a bağlı (`.readthedocs.yml`); `docs/` altında modül başına ayrı sayfalar.
- **CI (`.github/workflows/`):** test, lint, docs, benchmark, release, release-drafter, PR etiket zorunluluğu vb.
- **Çeviri akışı:** `scripts/update-translations.sh` → kaynak koddan `humanize.pot` çıkarıp her dilin `.po`'sunu güncelliyor ve `.mo` derliyor. Yeni dil ekleme README'de belgelenmiş.
- **Tarihçe:** Son commit tek ve taze — "Add Hindi (hi_IN) locale (#546)". Çalışma ağacı temiz.

Kısacası: küçük, olgun, iyi araçlanmış, tek amaca odaklı bir yardımcı kütüphane. Kod tabanının tamamı ~1.700 satır Python + çeviri dosyaları. Değişiklik yapmamı istediğiniz bir yön olursa hazırım.