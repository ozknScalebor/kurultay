Kullanıcının isteği: `intword` fonksiyonuna kısa biçim (1.2M, 3.4B) için bir `short` parametresi eklemek, varsayılan davranışı korumak ve test eklemek. Önce kod tabanını inceleyeyim.

`intword` fonksiyonunu `src/humanize/number.py` dosyasında ve testleri `tests/test_number.py` dosyasında buldum. Her ikisini de okuyorum.

Kalan intword testlerini ve README'de intword'ün nasıl belgelendiğini görüyorum.

Şimdi proje yapılandırmasını (doctest ayarları), i18n yardımcılarını ve docs referanslarını kontrol edeyim.

`[tool.pytest]` içinde `--doctest-modules` aktif, yani docstring örnekleri de test edilecek. README örneklerinin de test edilip edilmediğini ve i18n testlerini kontrol edeyim.

Tüm bağlamı topladım. Planım:

**Plan**
1. `src/humanize/number.py`: `human_powers` ile index-hizalanmış `short_human_powers` demeti ekleyeceğim (K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc, Gg).
2. `intword` imzasına `short: bool = False` ekleyeceğim; `short=True` iken birim sözcükleri yerine sözcüğe yapışık kısa sonek kullanılacak, ondalık ayracı (`decimal_separator()`) ve negatif önek davranışı korunacak. Varsayılan yol (`short=False`) birebir aynı kalacak — çoğul/çeviri (`_ngettext`) mantığı sadece uzun biçimde çalışacak.
3. Docstring'e `short` örnekleri ekleyeceğim (`--doctest-modules` aktif olduğu için bunlar doctest olarak da koşacak).
4. `tests/test_number.py`: kısa biçim tablosu, "short'un opt-in olduğu" (varsayılanın değişmediği) testi, sözcük↔sonek hizalama testi ve `test_intword_powers` genişletmesi.
5. README'ye bir kısa biçim örneği ekleyip tüm testleri çalıştırarak doğrulayacağım.

Şimdi uyguluyorum:

README örneğini ekleyip testleri çalıştırıyorum:

pytest kurulu değil; bağımlılıkları kurup testleri çalıştırıyorum:

Editable kurulum başarısız olmuş; hatayı görüp alternatif yol deniyorum:

Build dependency kurulumu ortamda başarısız. pytest'i tek başına kurup paketi `PYTHONPATH=src` ile koşmayı deniyorum:

PyPI erişimi kapalı (403), pytest kurulamıyor. Doğrulamayı stdlib `doctest` + pytest tablolarını birebir yansıtan bir script ile yapacağım:

`_version.py` hatch-vcs tarafından üretilen dosya, depoda yok. Geçici bir stub oluşturup çalıştırıyorum:

Tüm kontroller geçti. Son gözden geçirme ve temizlik yapıyorum:

Her şey doğru. Geçici doğrulama dosyalarını temizleyip son durumu kontrol ediyorum:

Tamamlandı. Değişikliklerin özeti:

## Yapılan değişiklikler

**1. `src/humanize/number.py`**
- `human_powers` ile index-hizalanmış yeni `short_human_powers` demeti eklendi: `K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc, Gg`
- `intword(value, format="%.1f", short=False)` — üçüncü parametre olarak `short: bool = False` eklendi:
  - `short=True` iken birim sözcüğü yerine sözcüğe yapışık kısa sonek kullanılır: `1.2M`, `3.4B`, `12.4K`, `-1.5K`
  - Googol için yaygın bir kısa sonek olmadığından tutarlılık adına `Gg` kullanıldı (`1.0Gg`)
  - Ondalık ayraç (`decimal_separator()`, örn. tr locale'de virgül), negatif önek, yuvarlama taşması (carry) mantığı ve `format` parametresi kısa biçimde de aynen çalışır
- Varsayılan yol (`short=False`) birebir korundu: `_ngettext` ile çoğul/çeviri yalnızca uzun biçimde değerlendirilmeye devam ediyor, dolayısıyla i18n çıktıları (örn. `'1,2 milyon'`) değişmedi
- Docstring'e `short` örnekleri eklendi (`--doctest-modules` aktif olduğu için bunlar CI'da doctest olarak da koşar)

**2. `tests/test_number.py`**
- `test_intword_short`: 39 vaka — binlikten googol'a tüm kademeler, negatifler, `<1000` değerler, `None`/NaN/Inf ve farklı `format` değerleri
- `test_intword_short_is_opt_in`: `intword(x)` == `intword(x, short=False)` == eski davranış, `short=True` ise farklı — varsayılanın değişmediğini kanıtlayan test
- `test_intword_short_suffixes_align_with_units`: her kademe için kısa biçimin uzun biçimin sözcüğünün sonekiyle birebir eşleşmesi
- `test_intword_powers` yeni demetin uzunluk uyumunu da kontrol ediyor

**3. `README.md`** — kısa biçim için bir örnek eklendi (`humanize.intword(12345591313, short=True)` → `'12.3B'`).

## Doğrulama

Ortamda PyPI erişimi kapalı olduğu için (403) pytest kurulamadı; bu yüzden doğrulamayı stdlib ile yaptım:
- Eklediğim pytest tablolarının **tam kopyasını** çalıştıran geçici bir script ile: tüm kısa biçim vakaları, opt-in testi ve hizalama testi → **hepsi geçti**
- `doctest.testmod(number)` ile modülün tüm docstring örnekleri (yeni `short` örnekleri dahil) → **geçti**
- `py_compile` ile her iki dosya sözdizimsel olarak doğrulandı; README örneği canlı olarak assert edildi

Geçici doğrulama dosyaları temizlendi; working tree'de yalnızca üç kaynak dosyadaki amaçlanan değişiklikler var. Ortamda `pip install -e .[tests]` çalıştırıp `pytest` ile tam süite bakmanız yeterli.