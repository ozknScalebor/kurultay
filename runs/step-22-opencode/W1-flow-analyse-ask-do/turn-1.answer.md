## humanize projesi analizi

**Ne işe yarıyor:** Sayıları, zaman farklarını ve dosya boyutlarını insan-okur formata çeviren Python kütüphanesi ("3 minutes ago", "1.0 MB", "123.5 million" gibi). MIT lisanslı, PyPI'daki popüler `humanize` paketi. 38 yerelleştirme (Türkçe dahil) destekliyor.

**Ana modüller** (`src/humanize/` altında):
- `time.py` — Zaman insanlaştırma: `naturaltime`, `naturaldelta`, `naturalday`, `naturaldate`, `precisedelta`
- `number.py` — Sayı insanlaştırma: `intcomma`, `intword`, `apnumber`, `ordinal`, `fractional`, `scientific`, `metric`, `clamp`
- `filesize.py` — `naturalsize` (KB/MB/MiB vb.)
- `lists.py` — `natural_list` ("A, B and C" formatı)
- `i18n.py` — Yerelleştirme altyapısı: `activate`/`deactivate`, ondalık/binlik ayraç yönetimi
- `__init__.py` — Herkese açık API; `__lazy_modules__` ile modüller tembel yükleniyor
- `locale/` — 38 dil için gettext `.po`/`.mo` katalogları

**Diğer önemli parçalar:**
- `tests/` — Modül başına pytest dosyaları + `test_benchmarks.py` (pytest-benchmark/codspeed)
- `docs/` — MkDocs tabanlı dokümantasyon (Read the Docs'a yayınlanıyor)
- `scripts/update-translations.sh` — Çeviri çıkarma/güncelleme (`humanize.pot` → `.po` → `.mo`)
- Araçlar: `pyproject.toml` (hatchling + hatch-vcs, Python ≥3.11), `tox.ini`, ruff + mypy strict, pre-commit
- Son commit: Hindi (`hi_IN`) yerel ayarı eklenecek şekilde aktif geliştiriliyor

Hiçbir şeyi değiştirmedim — sadece okuma yaptım.