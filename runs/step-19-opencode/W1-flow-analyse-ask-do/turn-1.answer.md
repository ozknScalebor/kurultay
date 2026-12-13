## Proje: `humanize` (Python)

**Ne işe yarıyor:** Sayı, zaman, dosya boyutu ve listeleri "insan okunur" metne çeviren popüler bir Python kütüphanesi (PyPI'daki `humanize`). Örn: `123455913` → `"123.5 million"`, `timedelta` → `"3 minutes ago"`, `1_000_000` byte → `"1.0 MB"`. 30'dan fazla dile (Türkçe dahil) yerelleştirilmiş, MIT lisanslı, zero-dependency bir paket.

### Ana modüller (`src\humanize\`)

| Dosya | İçerik |
|---|---|
| `__init__.py` | Paket girişi; 18 fonksiyonu dışa aktarıyor, lazy import kullanıyor |
| `time.py` (701 satır) | `naturaltime`, `naturaldelta`, `naturalday`, `naturaldate`, `precisedelta` — "3 minutes ago" tarzı zaman ifadeleri |
| `number.py` (614 satır) | `intcomma`, `intword`, `apnumber`, `ordinal`, `fractional`, `scientific`, `metric`, `clamp` — sayı biçimlendirme |
| `filesize.py` | `naturalsize` — byte → "1.0 MB" / "976.6 KiB" / GNU stili "976.6K" |
| `lists.py` | `natural_list` — `["one", "two", "three"]` → `"one, two and three"` |
| `i18n.py` (213 satır) | `gettext` tabanlı `activate`/`deactivate` + yerel ayara göre binlik/ondalık ayraçları |
| `locale\` | ~35 dil için `.po` çeviri dosyaları (tr_TR dahil) |

### Altyapı

- **Paketleme:** `pyproject.toml` + hatchling/hatch-vcs (sürüm git'ten), Python ≥3.11, `py.typed` ile tam tip desteği
- **Testler:** `tests\` altında modül başına test dosyaları (pytest + freezegun + pytest-benchmark); `--doctest-modules` ile docstring örnekleri de test ediliyor
- **Kalite:** Ruff (yoğun lint kuralları), mypy strict, pre-commit
- **Dokümantasyon:** `docs\` + MkDocs/ReadTheDocs
- **CI:** `.github\workflows\` altında test, lint, benchmark, release iş akışları

Hiçbir şeyi değiştirmedim. Ne üzerinde çalışmak istersin?