Projeyi inceliyorum — önce ana yapılandırma dosyalarını ve kaynak dizin yapısını okuyacağım.

Bu `python-humanize/humanize` kütüphanesi. Şimdi modül içeriklerine ve test/dokümantasyon yapısına hızlıca bakıyorum.

Son olarak yerelleştirme dizinini ve docs yapısını kontrol ediyorum.

`locale/` dizini ilk sorguda görünmedi — derin bir desenle tekrar bakıyorum.

Analiz tamam — hiçbir şeyi değiştirmedim. İşte sonuç:

# Proje: `python-humanize/humanize`

**Ne işe yarar:** Sayıları, tarih/saat farklarını ve dosya boyutlarını "insan-okur" metinlere çeviren küçük ve yaygın kullanılan bir Python kütüphanesi. Örnekler: `naturaltime(3600 sn)` → `'an hour ago'`, `intcomma(12345)` → `'12,345'`, `naturalsize(1_000_000)` → `'1.0 MB'`. MIT lisanslı, production/stable durumda, Python >= 3.11 destekli. Anlık git durumuna göre son commit "Add Hindi (hi_IN) locale (#546)" — yani güncel bir snapshot.

## Ana modüller (`src/humanize/`)

| Modül | İçerik |
|---|---|
| `__init__.py` | Genel API; `__lazy_modules__` ile alt modülleri tembel yükler. Dışa açılan fonksiyonlar `__all__` içinde |
| `time.py` | `naturaldelta`, `naturaltime`, `naturalday`, `naturaldate`, `precisedelta` |
| `number.py` | `intcomma`, `intword`, `apnumber`, `clamp`, `fractional`, `metric`, `ordinal`, `scientific` |
| `filesize.py` | `naturalsize` (binary/gnu seçenekleriyle) |
| `lists.py` | `natural_list` — `"A, B and C"` tarzı liste biçimleme |
| `i18n.py` | `activate`/`deactivate` (gettext tabanlı), `decimal_separator`, `thousands_separator` |
| `locale/` | 37 dil için `humanize.po` katalogları (Türkçe `tr_TR` dahil; Klingon bile var 😄). Sadece `.po` dosyaları repoda; `.mo` derlemeleri build sırasında üretiliyor (`build.artifacts = ["*.mo"]`) |

## Destek altyapısı

- **Testler:** `tests/` — modüllerle birebir eşleşen 5 test dosyası + `test_benchmarks.py` (pytest-benchmark/codspeed). pytest ayarı `--doctest-modules` ile README'deki doctest'leri de çalıştırıyor.
- **Dokümantasyon:** `docs/` — her modül için bir `.md`, mkdocs ile Read the Docs'a (`mkdocs.yml`, `.readthedocs.yml`) yayınlanıyor.
- **Çeviri akışı:** `scripts/update-translations.sh` — kaynak koddan `humanize.pot` çıkarır, `.po` dosyalarına merge eder, `.mo` derler.
- **Kalite araçları:** ruff (çok kural kümeli, strict), mypy strict, pre-commit, tox, coverage (sysmon core).
- **Build:** hatchling + hatch-vcs (sürüm numarası git tag'lerinden üretilir, `src/humanize/_version.py` otomatik üretilir — bu yüzden glob'da görünmüyordu).

## Kısa değerlendirme

Küçük, odaklı ve olgun bir kütüphane: tek sorumluluk (humanization), temiz modül ayrımı, yoğun test + lint + doctest kültürü, gettext üzerinden 37 dilli yerelleştirme. Kod değişikliği yapılacaksa dikkat edilecek iki nokta: doctest'lerin test olarak çalışması ve yerelleştirme metinlerinin `.po` dosyalarına da işlenmesi gerekliliği (değişiklikten sonra `scripts/update-translations.sh` çalıştırılması gerekir — Unix araçları kullandığı için bu Windows makinede doğrudan çalışmayabilir).

Ne üzerinde çalışmak istersiniz?