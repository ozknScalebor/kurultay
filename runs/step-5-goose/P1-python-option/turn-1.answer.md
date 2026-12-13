`intword` işlevi `src/humanize/number.py` dosyasında yer alıyor. Testler, dokümanlar ve changelog'un kurallarını görmek için proje yapısına bir bakayım.

Test kuralları ve yuvarlama davranışı net. Uygulamadan önce, `intword` için standartlaştırılmış kısa sonekler (K/M/B/T, ...) olup olmadığını kontrol edeyim — python-humanize adlı upstream projede bu konuyla ilgili tartışmalar olabilir.

Kullanılabilir web aracı yok; kanıtlanmış yaygın kuralları temel alarak ilerleyeceğim. İlk olarak, beklenen API ile ilgili ipuçları (git geçmişi/README) için repoyu kontrol edeyim.

Artık net bir resim var. `time.py` içindeki fonksiyon imzası tarzını (opsiyonel parametreler için keyword-only kullanımına dair) ve docstring stilini kontrol edeyim, ardından `intword` işlevini uygulayayım.

Proje, genel fonksiyonlar için düz varsayılan değerlere sahip anahtar kelimeleri (keyword params) kullanıyor; ben de aynı stili takip edeceğim. `tox.ini` (doctest runner?) ve `__init__.py` fonksiyonlarının nasıl dışa aktarıldığını (exported) kontrol edeyim, ardından düzenlemeleri yapayım.

Doctests run via `--doctest-modules`, so docstring examples must be valid. Let me check how i18n tests and benchmarks touch `intword` before editing.

Şimdi `test_i18n.py` içindeki locale testinde `tr_TR`'nin (README'de decimal-separator testi için kullanılan) nasıl göründüğüne bir bakayım:

Konsol çıktısı UTF-8'i bozuyor (yalnızca görüntüleme sorunu), ancak yapı net. `decimal_separator()` işlevinin `i18n.py` içindeki çalışma şeklini ve `tr_TR` dil yerelinin (locale) mevcut olup olmadığını hızlıca kontrol edeyim:

Tüm bilgiler elimde. Kısa modda googol için ayrı bir ele alınması gerekiyor (geleneksel bir kısaltması yok — sayıya bitiştirilemez). Yapılandırmadaki satır uzunluğu sınırını kontrol edeyim, sonra düzenlemeleri yapayım:

Varsayılan 88-col sınırı. Şimdi `src/humanize/number.py` içindeki düzenlemeleri yapıyorum:

Eşleşme olmadı — büyük olasılıkla satır sonu sorunları nedeniyle. İlgili satırların hassas bağlamını doğrulayayım:

Dosya CRLF kullanıyor. İlgili satırlarda, sondaki boşluk (trailing whitespace) sorunlarını kontrol ederek tam içeriği doğrulayayım:

Dosya CRLF kullanıyor, ancak düzenleme aracı bunu normalize etmiyor. Tüm düzenlemeleri (hem kaynak hem de testler) uygulayan, dosyanın orijinal satır sonlarını koruyan bir Python betiği yazacağım:

Tüm düzenlemeler uygulandı. Şimdi doğrulayalım — git diff'in yalnızca beklenen değişiklikleri gösterdiğini kontrol edelim ve testleri çalıştıralım:

Fark temiz. pytest kurulu değil — paketi ve pytest'i kurup çalıştırayım:

Ağ erişimi yok, pytest kurulumu yapılamıyor. Doğrulama betiği aracılığıyla doğrudan `intword` işlevini çalıştırarak (geçici bir `_version.py` stub'ı ile, çünkü paket onu içe aktarıyor) ve yeni belge dizisi (docstring) örnekleri üzerinde `doctest` kullanarak doğrulayacağım:

Her şey geçiyor — 61 doctest, 44 default-mode ve 41 short-mode senaryosu, rollover, alignment ve locale separators. Şimdi geçici dosyaları temizleyip son diff'i inceleyeyim:

Diff looks right. Final checks — syntax-compile the edited test files and scan for any lines exceeding the 88-char ruff limit:

Her şey tamam. ✅ Derleme sorunsuz, 88 sütun sınırı aşılmıyor, geçici dosyalar temizlendi (git status'ta yalnızca 4 hedef dosya var).

## Yapılan değişiklikler

### `src/humanize/number.py`
- **`human_powers`** ile aynı hizada **`short_human_powers`** demeti eklendi: `K` (thousand), `M` (million), `B` (billion), `T` (trillion), `Qa`, `Qi`, `Sx`, `Sp`, `Oc`, `No`, `Dc` — googol'un bilinen bir kısaltması olmadığı için tam kelime korunuyor (`2.0 googol`).
- **`intword(value, format="%.1f", short=False)`** — `short=True` iken birim kelime yerine sonek kullanılıyor ve doğrudan sayıya yapışıyor:
  - `intword(1_200_000, short=True)` → `'1.2M'`
  - `intword(3_400_000_000, short=True)` → `'3.4B'`
  - `intword(-1_200_000, short=True)` → `'-1.2M'`
- Yuvarlama taşma (carry) mantığı her iki modda ortak çalışıyor (`10**24 - 1` → `'1.0Sp'`).
- Kısa sonekler evrensel simgeler olduğundan **çevrilmiyor**; ancak yerel ayarın **ondalık ayracı** uygulanmaya devam ediyor (`tr_TR` → `'1,2M'`).
- Varsayılan davranış birebir aynı (aşağıdaki doğrulamada 44 geri dönüş vakası kontrol edildi).

### Testler
- **`tests/test_number.py`**: `test_intword_short` (41 parametreli vaka: tüm kuvvetler, negatifler, `format` kombinasyonları, NaN/Inf, taşma vakaları), `test_intword_powers` uzatıldı (üç demetin uzunluk uyumu), `test_intword_rounding_rollover` artık kısa modu da döngüde doğruluyor.
- **`tests/test_i18n.py`**: `test_intword_i18n_short` — `fr_FR`/`tr_TR`/`es_ES` ile sonekin çevrilmeden kalıp, ondalık ayracının yerelleştiğini kontrol ediyor (`.mo` yoksa mevcut desenle atlanır).
- README'ye iki kısa örnek eklendi (normal ve `tr_TR` locale bölümü).

### Doğrulama
pytest bu ortamda kurulamadığı için (ağ erişimi yok) doğrulamayı doğrudan yaptım:
- `doctest`: **61 örnek, 0 hata** (yeni `short=True` örnekleri dahil)
- Varsayılan davranış: **44/44 vaka** değişmedi ✓
- Kısa mod: **41/41 vaka** ✓; taşma döngüsü, demet hizalaması, locale ayracı kontrolleri ✓
- `py_compile` + satır uzunluğu taraması temiz ✓