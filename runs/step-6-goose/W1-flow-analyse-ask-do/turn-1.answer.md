Projeyi incelemeye başlıyorum. Önce genel yapıyı görelim:

Bu tanıdık bir yapı — `humanize` Python kütüphanesi gibi görünüyor. Detayları doğrulamak için ana dosyaları okuyorum:

Şimdi ana modüllerdeki fonksiyonları detaylı inceliyorum:

Küçük modülleri de kontrol edip tam resmi çıkarayım:

Analiz tamamlandı. Hiçbir şeyi değiştirmedim — işte özet:

# 📦 Proje Analizi: `humanize`

## Ne işe yarıyor?

Bu, **`humanize` Python kütüphanesinin kaynak kodu** (PyPI'da yayınlanan, MIT lisanslı, üretim aşamasında "Production/Stable" bir paket). Amacı: makine dostu değerleri **insan-okunur metinlere dönüştürmek**:

- `123455913` → `'123.5 million'`
- `timedelta(seconds=3600)` → `'an hour ago'`
- `1_000_000` (byte) → `'1.0 MB'`
- `1/3` → `'1/3'`

**Python ≥ 3.11** gerektiriyor ve **35+ dile yerelleştirilmiş** durumda (Türkçe dahil — `tr_TR` mevcut ✅).

## 📁 Dizin Yapısı

```
humanize/
├── src/humanize/          # Ana paket (~1.700 satır)
│   ├── __init__.py        # 58 satır — modülleri toplar
│   ├── number.py          # 614 satır — sayı humanizasyonu
│   ├── time.py            # 701 satır — zaman/delta humanizasyonu
│   ├── filesize.py        # 111 satır — dosya boyutu
│   ├── i18n.py            # 213 satır — gettext tabanlı yerelleştirme
│   ├── lists.py           # 40 satır — liste birleştirme
│   ├── locale/            # 37 dil için .po/.mo çeviri dosyaları (tr_TR dahil)
│   └── py.typed           # Type-hint işaretçisi
├── tests/                 # ~1.970 satır test (pytest, doctest, benchmark dahil)
├── docs/                  # MkDocs dokümantasyonu (README'den üretiliyor)
├── scripts/
│   └── update-translations.sh   # Çevirileri güncelleme/derleme (msgfmt vb.)
├── pyproject.toml         # Hatchling + hatch-vcs (sürüm Git'ten gelir), ruff + strict mypy
├── tox.ini / mkdocs.yml / README.md / LICENCE (MIT)
```

## 🔧 Ana Modüller ve Fonksiyonlar

### `number.py` (614 satır, 9 fonksiyon) — Sayılar
| Fonksiyon | İş |
|---|---|
| `ordinal()` | 3 → `'3rd'` (cinsiyet parametresi ile bazı dillerde) |
| `intcomma()` | `12345` → `'12,345'` |
| `intword()` | `123455913` → `'123.5 million'` |
| `apnumber()` | 4 → `'four'` (Associated Press stili) |
| `fractional()` | `0.5` → `'1/2'` |
| `scientific()` | `0.3` → `'3.00 x 10⁻¹'` (unicode üst simge) |
| `clamp()` | `None` → `'-'` vb. varsayılan dönüşüm |
| `metric()` | SI önekleriyle biçimlendirme (`1.5 k`, `2 M`) |
| `_format_not_finite()` | NaN/inf desteği (9 yerden çağrılıyor) |

### `time.py` (701 satır, 14 fonksiyon) — Zaman
| Fonksiyon | İş |
|---|---|
| `naturaldelta()` | timedelta → `'17 minutes'` |
| `naturaltime()` | `'3 seconds ago'` / `'in 3 seconds'` |
| `naturalday()` | `'today'`, `'yesterday'`, `'Jun 05'` |
| `naturaldate()` | `'Jun 05 2007'` |
| `precisedelta()` | `'2 days, 1 hour and 33.12 seconds'` (min birim/suppress destekli) |
| Yardımcılar | `Unit` (Enum), `_quotient_and_remainder`, `_suitable_minimum_unit` vb. |

### `filesize.py` (111 satır)
- `naturalsize()`: `1_000_000` → `'1.0 MB'`, `binary=True` → `'976.6 KiB'`, `gnu=True` → `'976.6K'`

### `i18n.py` (213 satır) — Yerelleştirme çekirdeği
- `activate("tr_TR")` / `deactivate()` — thread-safe gettext yönetimi
- `_gettext`, `_ngettext`, `_pgettext` — tüm modüllerin çeviri katmanı
- `thousands_separator()` / `decimal_separator()` — yerel sayı biçimleri (`tr_TR` için `1.234.567,89`)

### `lists.py` (40 satır)
- `natural_list()` → `['a', 'b', 'c']` → `'a, b and c'`

## 🧪 Test ve Kalite Altyapısı

- **`tests/`**: modül başına test dosyaları (`test_time.py` en büyüğü, 884 satır) + `test_benchmarks.py` (pytest-codspeed ile performans)
- **Kalite**: `ruff` (agresif lint kuralları), **strict** `mypy`, `--doctest-modules` (README'deki örnekler doğrudan test ediliyor), coverage `sysmon` ile
- **Build**: hatchling + hatch-vcs (sürüm numarası Git etiketinden), `.mo` dosyaları build artifact'ı

**Özet**: İyi yapılandırılmış, katkıya açık, uluslararası destekli bir yardımcı kütüphane. Değişiklik yapmadan önce hangi alan üzerinde çalışmak istediğinizi söylerseniz oraya odaklanabilirim.