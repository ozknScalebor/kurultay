Projeyi incelemeye başlıyorum — önce ana dosyaları ve dizin yapısını okuyacağım.

Ana yapı netleşti. Şimdi modüllerin içeriğine ve diğer dizinlere hızlıca bakıyorum.

Locale dizini için kalıbı düzeltip tekrar bakıyorum ve modül satır sayılarını alıyorum.

Analiz tamam — hiçbir dosyaya dokunmadım. İşte özet:

## Proje: `humanize` (python-humanize/humanize)

**Ne işe yarar:** Sayıları ve zamanı "insani" okunabilir metne çeviren, yaygın kullanımlı, sıfır-bağımlılıklı bir Python kütüphanesi. Örnekler: `12345 → '12,345'`, `timedelta(seconds=3600) → 'an hour ago'`, `1_000_000 → '1.0 MB'`, `1/3 → '1/3'`. Gettext tabanlı olarak 37 yerelleştirmeye çevrili (tr_TR dahil).

**Ana modüller** (`src/humanize/`, toplamda ~1.737 satır):

| Dosya | İçerik |
|---|---|
| `__init__.py` (58) | Genel API; `__lazy_modules__` ile modüller tembel yükleniyor; `__all__` listesi |
| `time.py` (701) | `naturaltime`, `naturaldelta`, `naturalday`, `naturaldate`, `precisedelta` — en büyük modül |
| `number.py` (614) | `intcomma`, `intword`, `apnumber`, `ordinal`, `fractional`, `scientific`, `clamp`, `metric` |
| `i18n.py` (213) | `activate`/`deactivate` (gettext), `decimal_separator`, `thousands_separator` |
| `filesize.py` (111) | `naturalsize` (`binary`, `gnu` seçenekleri) |
| `lists.py` (40) | `natural_list` → `["a", "b", "c"] → "a, b and c"` |

**Diğer önemli bileşenler:**
- `src/humanize/locale/<yerel>/LC_MESSAGES/humanize.po(+.mo)` — 37 dil; son commit `4816b46` Hindi'yi (hi_IN) eklemiş. Çeviri akışı `scripts/update-translations.sh` ile yürütülüyor.
- `tests/` — modül başına bir test dosyası (`test_number.py`, `test_time.py`, `test_i18n.py`, `test_filesize.py`, `test_lists.py`) + `test_benchmarks.py` (pytest-codspeed ile benchmark).
- `docs/` + `mkdocs.yml` + `.readthedocs.yml` — mkdocs tabanlı dokümantasyon (Read the Docs).
- Derleme: **hatchling + hatch-vcs** — sürüm numarası git etiketinden üretiliyor, `_version.py` yalnızca derleme anında oluşur (bu yüzden kaynaktan import ederken stub gerekiyor, hafızamda da kayıtlı).
- Kalite araçları: `ruff` (geniş lint seti), `mypy --strict`, `pytest>=9` (`--doctest-modules` ile README/dokümantasyon örnekleri de test ediliyor), `pre-commit`, `tox.ini`. Python >= 3.11 gerektiriyor.

**Depo durumu:** detached HEAD @ `4816b46`, çalışma ağacı temiz.

Kısacası: bu, bakımlı ve sıkı test/lint disiplinine sahip, küçük ve odaklı bir yardımcı kütüphane. Ne yapmamı isterseniz onu söylemeniz yeterli.