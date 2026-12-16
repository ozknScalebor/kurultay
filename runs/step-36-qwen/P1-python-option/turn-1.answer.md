`intword` fonksiyonunu bulup mevcut davranışını inceleyeyim, sonra `short` parametresini ekleyeceğim.

`intword` fonksiyonunu gördüm. Şimdi mevcut testleri inceleyeyim.

Şimdi i18n testlerini ve dokümantasyon yapısını kontrol edeyim.

Yapıyı anladım. Şimdi README'nin ve dokümantasyonun nasıl üretildiğine bakayım (docstring'lerden mı üretiliyor).

`pyproject.toml`'a göre doctests çalışıyor (`--doctest-modules`) — yani docstring örnekleri de doğru olmalı. Docs yapısına hızlıca bakayım.

Docs mkdocstrings ile docstring'lerden otomatik üretiliyor, yani docstring'i güncellemek yeterli. Şimdi `short` parametresini uygulayacağım:

Şimdi `intword` fonksiyonunu güncelleyeceğim:

Şimdi testleri ekleyeceğim. Önce test dosyasının başını kontrol edeyim:

Şimdi test dosyasına `short` testlerini ekleyeceğim — önce `test_intword_powers`'ı güncelleyip, ardından yeni parametrize test ve carry (taşıma) davranışının short varyantlarını ekliyorum:

Şimdi testleri çalıştırmayı deneyeyim (kurulum yapmadan, sadece mevcut araçlarla):

pytest sistemde yok. Projede hazır bir venv var mı bakayım:

pytest kurulu değil ve bilgisayara kurulum yapmam yasak. Python 3.12 var; doğrulamayı stdlib `doctest` ile ve pytest'siz çalışan küçük bir geçici betikle yapacağım. Önce `_version.py` gibi import zamanı bağımlılıkları kontrol edeyim:

`_version.py` hatch-vcs ile build zamanında üretiliyor, package import'u onunla çökmesin diye geçici betikte sahte bir modül enjekte edeceğim. Doğrulama betiğini yazıp çalıştırıyorum (sonunda sileceğim):

Tüm kontroller geçti (64 doctest + 35 varsayılan davranış + 32 short senaryosu + carry testleri). Geçici betiği siliyorum:

Son olarak değişikliklerin durumunu doğrulayayım:

Tamamlandı. Değişiklikler:

**`src/humanize/number.py`**
- `human_powers` ile hizalı yeni `human_powers_short` demeti eklendi: `K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc`; googol için `None` (yaygın bir kısaltma olmadığından tam kelime kalıyor).
- `intword(value, format="%.1f", short=False)` imzasına `short` parametresi eklendi. `short=True` iken sayma eki boşluksuz bitişik yazılıyor (`1.2M`, `3.4B`), çoğul/çeviri mantığı atlanıyor (kısaltmalar değişmez), locale ondalık ayracı yine uygulanıyor. `short=False` (varsayılan) davranışta hiçbir değişiklik yok.
- Docstring'e kısa biçim örnekleri ve `Args` açıklaması eklendi (bu örnekler `--doctest-modules` ile doctest olarak çalışıyor).

**`tests/test_number.py`**
- Yeni `test_intword_short`: 32 parametrize senaryo — tüm büyüklükler, negatifler, `format` kombinasyonları, `NaN`/`inf`/`None`, 999.999… carry (taşıma) durumu ve googol geri düşüşü.
- `test_intword_rounding_rollover` short varyantlarıyla genişletildi (10^e−1 değerlerinin bir üst birime taşınması her birim için `short=True` ile de doğrulanıyor).
- `test_intword_powers` artık `human_powers_short` uzunluk hizasını da kontrol ediyor.

**Doğrulama:** Bu bilgisayarda pytest kurulu değildi ve kurulum yapmam yasak olduğu için yalnızca stdlib kullanan geçici bir betikle çalıştırdım: 64 doctest (7 yeni örnek dahil), 35 varsayılan davranış kontrolü, 32 `short=True` senaryosu ve tüm carry testleri — **0 hata**. Betik sonrasında silindi; projede yalnızca bu iki dosya değişti.

Örnekler: `intword(1_200_000, short=True)` → `'1.2M'`, `intword("12400", short=True)` → `'12.4K'`, `intword(3_400_000_000, short=True)` → `'3.4B'`, `intword(2*10**100, short=True)` → `'2.0 googol'`.

Not: T üstündeki ekler (Qa, Qi, Sx, …) için tek yaygın standart yok; plaka/oyun gösterimlerindeki bilinen kuralı seçtim, isterseniz farklı bir şemaya (örn. SI önekleri) kolayca çevrilebilir.