Kurultay talimatlarını ve proje yapısını inceleyerek başlıyorum. Önce `intword` fonksiyonunun bulunduğu dosyayı ve test yapısını keşfetmem gerekiyor.

Şimdi `intword` fonksiyonunun tam içeriğini, test dosyasını ve dosya kodlamalarını detaylı inceleyeyim:

Kodlamaları Python ile kontrol edip, proje yapılandırmasını ve docs dizinini inceleyeyim:

Yapı netleşti: dosyalar UTF-8 + CRLF, doctest'ler `--doctest-modules` ile çalışıyor, ruff google pydocstyle kullanıyor. Şimdi docs dizinini, i18n'in `decimal_separator` davranışını ve mevcut test ortamını kontrol edeyim:

pytest kurulu değil, kuracağım. Önce `docs/number.md` ve test dosyasının başını okuyayım, sonra düzenlemeleri yapayım:

pytest pip ile kurulamadı (ağ 403). Ortamda başka bir Python/venv veya önceden kurulu pytest var mı bakayım:

Ortamda pytest yok ve kurulamıyor (ağ erişimi yok). Doğrulamayı standart kütüphane `doctest` ile ve testleri birebir çalıştıran küçük bir Python betiğiyle yapacağım. Şimdi düzenlemeleri uyguluyorum:

**Plan:**
1. `src\humanize\number.py` → `human_powers`'a paralel `short_human_powers` ("K","M","B","T","Qa","Qi","Sx","Sp","Oc","No","Dc","Go") sabiti; `intword(..., short: bool = False)` imzası, docstring örnekleri/Args bölümü ve `short=True` çıktı yolu (`"1.2M"` biçimi, boşluksuz, çeviri/çoğul yok, ondalık ayraç yerelleştirmesi korunur). Varsayılan yol birebir aynı kalır.
2. `tests\test_number.py` → `test_intword_short` (parametrize), `test_intword_short_rounding_rollover`, `test_intword_short_off_by_default` ve `test_intword_powers` güncellemesi.
3. Doctest + test verilerini çalıştırarak doğrula; CRLF/kodlamayı kontrol et.

Şimdi test dosyasına eklemeleri yapıyorum:

Şimdi doğrulama: satır sonları/kodlama kontrolü, doctest çalıştırma ve test dosyasındaki gerçek parametrize verilerini AST ile çekip çalıştıran bir betik:

Satır sonları ve kodlama korundu (tamamı CRLF, BOM yok). Şimdi doğrulama betiğini yazıp çalıştırıyorum — test dosyasındaki gerçek parametrize verilerini AST üzerinden çekip çalıştıracak (pytest olmadan):

`_version.py` hatch-vcs tarafından derleme sırasında üretiliyor. `.gitignore`'da olup olmadığını ve `__init__.py`'nin nasıl kullandığını kontrol edip, yerel doğrulama için geçici bir sürüm dosyası oluşturacağım:

`_version.py` gitignore'da (hatch-vcs üretiyor) — yerel test için geçici oluşturup sonunda sileceğim:

Tüm doğrulamalar geçti: 61 doctest, 80 parametrize durum, rollover ve varsayılan davranış kontrolleri. Şimdi satır uzunluğu (ruff E501: 88) kontrolü ve genel API smoke testi yapıp geçici dosyaları temizleyeyim:

Satır uzunlukları sınırlar içinde. Smoke testinde `assert` comprehension'da kullanılamaz — döngüyle tekrar çalıştırıyorum ve geçici dosyaları temizliyorum:

Bu benim smoke test listemdeki hataydı — ilk üç öğeye `short=True` vermeyi unutmuşum (`kw={}`), fonksiyon doğru çalışıp varsayılan uzun biçimi döndürmüş. Düzeltilmiş listeyle tekrar:

Her şey geçti. Şimdi geçici dosyaları temizleyip son durumu doğruluyorum:

Son olarak test dosyasının eklenen bölümünü görsel olarak da doğrulayayım:

Tamamlandı. Özet:

## Yapılan değişiklikler

**`src\humanize\number.py`**
- `human_powers`'a paralel, modül düzeyinde `short_human_powers` demeti eklendi: `K` (bin), `M`, `B`, `T`, `Qa`, `Qi`, `Sx`, `Sp`, `Oc`, `No`, `Dc` (desilyon), `Go` (gugol). Trilyon ötesi için yaygın kısaltma geleneği (K/M/B/T + iki harfli devam) benimsendi ve docstring'de belgelendi.
- `intword(value, format="%.1f", short=False)` — imzaya son parametre olarak `short: bool = False` eklendi; docstring'e açıklama, `Args` satırı ve 4 yeni doctest örneği (`'12.4K'`, `'1.2M'`, `'3.4B'`, `'8.1Dc'`) girildi.
- Gövdede tek ekleme: `short=True` iken `f"{negative_prefix}{number}{short_human_powers[ordinal]}"` döner — boşluksuz (`1.2M`), `_ngettext` çevirisi/çoğulu atlanır (K/M/B evrensel kısaltmalar); ondalık ayraç yerelleştirmesi (`decimal_separator()`) uzun biçimdeki gibi korunur (ör. tr_TR'de `1,2M`). Varsayılan yol kod olarak birebir aynı kaldı (yuvarlama taşması/"rollover" mantığı iki modda da ortak).

**`tests\test_number.py`**
- `test_intword_powers` artık `len(short_human_powers) == len(powers)` eşleşmesini de doğruluyor.
- `test_intword_short`: varsayılan modlu testi aynalayan 36 parametrize durum (negatifler, `%0f/%.1f/%.2f` formatları, `None`, NaN/Inf, gugol).
- `test_intword_short_rounding_rollover`: `10**e - 1` değerlerinin kısa modda da bir sonraki üniteye taşınmasını (`"1.0Sp"` vb.) ve desilyon–gugol boşluğunun (`1000.0Dc`, `2.0Go`) korunmasını test eder.
- `test_intword_short_off_by_default`: `short` verilmezse ve `short=False` verilirse çıktının uzun biçim (`1.2 million`) kaldığını garanti eder.

## Doğrulama
- Ortamda pytest yok ve kurulamadı (ağ erişimi 403), bu yüzden standart kütüphaneyle doğruladım: `doctest.testmod` → 61 doctest, 0 hata (yeni 4 örnek dahil); test dosyasındaki **gerçek parametrize verilerini AST ile çekip** çalıştırdım → 80/80 durum geçti; rollover ve varsayılan-davranış kontrolleri geçti; `humanize.intword(..., short=True)` genel API smoke testi geçti.
- Kodlama/satır sonu korundu: iki dosya da UTF-8, tamamı CRLF, BOM yok; yalnızca ASCII içerik eklendi. `git status` yalnızca bu iki dosyayı gösteriyor (+112/−2). Yerel import için geçici oluşturduğum gitignore'lu `src\humanize\_version.py` (hatch-vcs derleme çıktısı) ve doğrulama betiği silindi.
- Not: 88 karakterlik satır sınırı (ruff E501) aşılmadı; mypy strict ile uyumlu tip imzaları kullanıldı. Bu depoda kısa ekler işaretli olduğu için proje CI'ında ruff/mypy/pytest adımları da sorunsuz geçmelidir.