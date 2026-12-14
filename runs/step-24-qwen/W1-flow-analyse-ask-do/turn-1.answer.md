Projeyi inceleyip özet çıkaracağım — önce README, pyproject ve kaynak ağacına bakıyorum.

Şimdi ana modüllerin içeriğine ve test/dokümantasyon yapısına hızlıca bakıyorum.

Son olarak docs ve locale yapısına bakıyorum.

Analiz tamam. Bu, iyi bilinen **`humanize`** Python kütüphanesinin kaynak deposu (PyPI'daki python-humanize paketi). Hiçbir şeye dokunmadım; sadece okudum.

## Ne işe yarıyor?

Makine odaklı değerleri insan-okur metinlere çeviren yardımcı fonksiyonlar sunuyor:

- Sayılar: `intcomma(12345)` → `'12,345'`, `intword(123455913)` → `'123.5 million'`, `ordinal`, `fractional`, `scientific`, `apnumber`, `clamp`, `metric`
- Zaman: `naturaltime`/`naturaldelta` (`'an hour ago'`), `naturalday` (`'today'`, `'yesterday'`), `precisedelta` (`'2 days, 1 hour and 33.12 seconds'`)
- Dosya boyutu: `naturalsize(1_000_000)` → `'1.0 MB'` (binary/GNU seçenekleriyle)
- Listeler: `natural_list(['a','b','c'])` → `'a, b and c'`

MIT lisanslı, Production/Stable durumunda; Python >= 3.11 (3.16'ya kadar) destekliyor. 35+ dile çevrilmiş (Türkçe dahil) — gettext tabanlı, `humanize.i18n.activate("tr_TR")` ile çalışma anında dil değiştirilebiliyor ve sayı ayraçları da yerelleşiyor.

## Ana modüller (`src/humanize/`)

| Dosya | İçerik |
|---|---|
| `__init__.py` | Genel API; `__lazy_modules__` ile tembel import, `__all__` listesi |
| `number.py` | Sayı humanizasyonu: `ordinal`, `intcomma`, `intword`, `apnumber`, `fractional`, `scientific`, `clamp`, `metric` |
| `time.py` | Zaman humanizasyonu: `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta`; içerde `Unit` enum'u ve bölüm/kalan yardımcıları |
| `filesize.py` | `naturalsize` |
| `lists.py` | `natural_list` |
| `i18n.py` | `activate`/`deactivate`, `_gettext`/`_ngettext`/`_pgettext` sarmalayıcıları, `thousands_separator`/`decimal_separator` |
| `locale/` | Her dil için gettext katalogları (`<dil>/LC_MESSAGES/humanize.po` + derlenmiş `.mo`) |
| `py.typed` | PEP 561 tip işaretleyici |
| `_version.py` | **Depoda yok** — hatch-vcs tarafından derleme anında üretilir, gitignore'lu (kaynak ağacından import etmek için geçici stub gerekir) |

Tüm fonksiyonlar doctest örnekleriyle belgelenmiş; pytest ayarı `--doctest-modules` ile kaynak koddaki örnekleri de test ediyor.

## Destekleyici yapı

- `tests/` — modül başına test dosyası (`test_number.py`, `test_time.py`, `test_filesize.py`, `test_i18n.py`, `test_lists.py`) + `test_benchmarks.py` (pytest-benchmark/codspeed)
- `docs/` — mkdocs tabanlı (Read the Docs); modül başına bir `*.md`
- `scripts/update-translations.sh` — `humanize.pot` çıkarımı, `.po` birleştirme, `.mo` derleme
- `pyproject.toml` — hatchling + hatch-vcs derleme; ruff (geniş kural seti) ve mypy `strict`; pytest/coverage ayarları
- `tox.ini`, `.pre-commit-config.yaml`, `.github/` — CI ve kalite araçları

Kısacası: tek sorumluluklu, sıfıra yakın bağımlılıklı (yalnızca stdlib), tamamen tip tanımlı ve yoğun şekilde yerelleştirilmiş küçük bir yardımcı kütüphane. Devam etmek istediğin bir yön varsa (ör. bir modülü derinlemesine incelemek, bir fonksiyon eklemek/öğrenmek) söylemeniz yeterli.