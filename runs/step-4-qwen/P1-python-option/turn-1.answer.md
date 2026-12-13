`intword` fonksiyonunu ve testlerini inceleyip `short` parametresini ekleyeceğim. Önce kaynak kodu okuyayım.

`intword` kaynak kodunu gördüm. Şimdi mevcut testleri ve dokümanları inceleyeyim.

Test yapısını gördüm. Şimdi dokümantasyon ve i18n test kısımlarına bakayım.

Dokümanlar mkdocstrings ile otomatik üretiliyor (`::: humanize.number`), yani docstring güncellemesi yeterli. Şimdi `__init__.py` dışa aktarımını ve test/lint yapılandırmasını kontrol edeyim.

Yapı netleşti. Önemli bir detay: pytest `--doctest-modules` ile çalışıyor, yani docstring örnekleri de test edilmiş olacak. Şimdi değişiklikleri yapayım.

**1. `src/humanize/number.py` — kısa eklerin (suffix) tanımı:**

**2. `intword` fonksiyon imzası ve docstring:**

**3. Fonksiyon gövdesi — kısa dal, varsayılan yol aynı kalacak:**

**4. Testler — `tests/test_number.py`:**

Yukarıdaki düzenlemede hatalı bir satır kalmış (taslak artığı koşullu ifade). Düzelteyim:

Şimdi yuvarlama-taşıma (carry) testini `short=True` ile de kapsayacak şekilde genişleteyim:

Kısa formdaki mantissayı ayıklamak için kullandığım karakter-seti `rstrip` kırılgan olur; onu tam ek (suffix) çıkarımıyla değiştireyim:

Şimdi doğrulama zamanı. Test ortamını kontrol edip testleri çalıştırayım:

humanize sistemde kurulu değil. Mevcut araçları ve olası bir tox/venv ortamı var mı bakayım:

pytest kurulu değil. İzole bir venv kurup test bağımlılıklarını yükleyeceğim. Önce bağımlılıkları ve .gitignore'u kontrol edeyim:

pyproject'ta `dependencies` görünmüyor; i18n'in babel kullanımını hızlıca kontrol edeyim ve venv'i repo dışında oluşturayım:

i18n yalnızca stdlib gettext kullanıyor — test için sadece pytest yeterli. Repo dışında geçici bir venv kurup testleri çalıştırıyorum:

PyPI erişimi proxy tarafından engelleniyor (403) — pytest kurulamıyor. Doğrulamayı pytest'e ihtiyaç duymadan yapacağım: test dosyasındaki **gerçek parametrize verilerini ve test gövdelerini** AST ile alıp aynı iddiaları koşan bir doğrulama betiği + modül doctest'leri:

`_version.py` hatch-vcs tarafından üretilen (gitignore'lu) bir dosya; editable kurulum olmadığı için yok. Git etiketinden sürümü alıp minimal dosyayı üreteyim:

76 parametrize vaka (varsayılan + short) ve doctest'ler geçti. Sondaki kendi kontrolümde yanlış beklenti yazmışım: `intword(1234)` zaten mevcut davranışta "1.2 thousand" döndürüyor (eşik 1000). Kontrolü düzelteyim:

Hepsi yeşil. Son olarak tüm değişikliği `git diff` ile gözden geçireyim:

Tamamlandı. Değişiklikler ve doğrulama sonuçları:

## Yapılan değişiklikler

**`src/humanize/number.py`**
- `powers`/`human_powers` ile birebir hizalı `short_powers` tanımlandı: `K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc, Go` (googol için `Go`).
- `intword(value, format="%.1f", short=False)` — yeni parametre sonda eklendi, mevcut konumsal çağrılar etkilenmez.
- `short=True` iken aynı sayı biçimlendirme hattı (yakalama/carry mantığı, negatif ön ek, `format`, locale ondalık ayracı) korunur; sadece `f"{number}{suffix}"` döner. Varsayılan dal birebir aynı; ayrıca short modda gettext çağrısı yapılmaz (ekler çevrilmez).
- Docstring'e üç yeni doctest örneği ve `short` Args açıklaması eklendi (mkdocstrings dokümanı bunu otomatik alır).

**`tests/test_number.py`**
- `test_intword` parametrize listesine 33 yeni `short=True` vakası (K→Go tüm kademeler, negatifler, `%.0f`/`%.2f`/`%.3f`, taşma vakaları `999500→1M`, NaN/Inf/None).
- `test_intword_rounding_rollover`, short modda da carry davranışını (`10**24-1 → "1.0Sp"` vb.) doğrulayacak şekilde genişletildi.
- `test_intword_powers`, `short_powers` hizalamasını da kontrol ediyor.
- Varsayılan davranışın değişmediğini, mevcut tüm long-form vakalarının aynen kalması ve geçmesi kanıtlıyor.

## Doğrulama

Bu ortamda PyPI proxy'si pytest kurulumunu engelliyor (403). Bu yüzden pytest yerine doğrulama betiği (`.qwen/tmp/verify_intword.py`) ile:
- `test_intword`'un **gerçek parametrize verilerini** AST ile çekip aynen koştum: **76 vaka OK** (eski 43 + yeni 33)
- `test_intword_powers` ve `test_intword_rounding_rollover` gövdelerini aynen koştum: **OK**
- `--doctest-modules` eşleniği olarak `number.py` doctest'leri: **60 test, 0 hata** (yeni short örnekleri dahil)

Örnek çıktılar: `intword(1_200_000, short=True) → '1.2M'`, `intword(3_400_000_000, short=True) → '3.4B'`, `intword(999_500, "%.0f", short=True) → '1M'`.

**Notlar:** pytest runner, ruff ve mypy bu ortamda çalıştırılamadı (paket kurulamıyor). Ayrıca yerel çalıştırma için hatch-vcs'in ürettiği (gitignore'lu) `src/humanize/_version.py` dosyasını geçici olarak oluşturdum. Tasarım tercihi olarak thousand→`K` (büyük harf) seçildi; `Qi`/`Sx` gibi iki harfli ekler kısa ölçek standartlarındaki yaygın kısaltmalardır — isterseniz farklı bir ek setine (örn. SI: `k, M, G, T`) kolayca çevrilebilir.