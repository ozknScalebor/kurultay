Bu projedeki `intword` fonksiyonunu inceleyip `short` parametresini eklemeyi planlıyorum. Önce depoyu keşfedeyim.

Şimdi `intword` fonksiyonunun tamamını, test dosyasını ve docs'u okuyayım.

Şimdi proje yapısını (pyproject, tox, docs) ve dosyanın başını inceleyeyim.

Ortamı ve kalan bağlamı netleştirip kurulumu paralel başlatayım (pytest yok).

pip kurulumu ağ engeline takıldı (proxy 403). Bu durumda stdlib `doctest` + düz Python doğrulamasıyla ilerleyeceğim. Önce `i18n` modülünün babel'e olan bağımlılığını kontrol edeyim.

babel artık runtime'da gerekmiyor (stdlib `gettext` kullanılıyor), bu yüzden doğrulamayı stdlib ile yapabilirim. Planım:

**Plan**
1. `src/humanize/number.py`: `human_powers`'a paralel bir `short_units` demeti ekle (K, M, B, T, Qa, Qt, Sx, Sp, Oc, No, Dc, Go); `intword(..., short: bool = False)` imzası + docstring örnekleri; `short=True` ise boşluksuz sembol, aksi halde mevcut `_ngettext` yolu **birebir aynı** kalsın.
2. `tests/test_number.py`: `test_intword_powers`'ı genişlet, tüm sembolleri uçtan uca test eden `test_intword_short` + pozisyonel kullanım testi ekle.
3. `README.md`: kısa biçim örneği ekle.
4. pytest kurulamadığı için (proxy 403) stdlib `doctest` + assert betiğiyle doğrula.

Şimdi geçici doğrulama betiğini yazıp çalıştırayım (doctest + tüm kısa biçim üsseçleri + varsayılan davranış karşılaştırması).

`_version.py` hatch-vcs tarafından build sırasında üretiliyor (repoda yok). Doğrulama için geçici bir stub oluşturup (gitignore'da olması muhtemel) tekrar deneyeyim.

Tüm doğrulamalar geçti. Şimdi geçici betiği silip son durumu kontrol edeyim.

Tamamlandı. Özet:

## Yapılan değişiklikler

### 1. `src/humanize/number.py`
- **`short_units`** demeti eklendi (`human_powers` ile aynı sırada, paralel): `K, M, B, T, Qa, Qt, Sx, Sp, Oc, No, Dc, Go` (thousand→K, million→M, billion→B, trillion→T, …, googol→Go).
- **İmza:** `def intword(value, format="%.1f", short: bool = False) -> str` — varsayılan `False`, yani **varsayılan davranış birebir aynı** (`short` isteğe bağlı, pozisyonel veya keyword ile kullanılabilir).
- `short=True` olduğunda birim `_ngettext`'ten değil `short_units`'tan alınır ve **boşluksuz** yazılır (`1.2B`); sayı kısmı (`format`, yerel ondalık ayırıcı), negatif işaret, yuvarlama taşıma (carry) mantığı ve `None`/`NaN`/`Inf` yolları tamamen aynı kodu kullanır.
- Docstring'e kısa açıklama, `short` Args girdisi ve 3 doctest örneği eklendi (`'12.4K'`, `'1.2B'`, `'8.1Dc'`).

### 2. `tests/test_number.py`
- `test_intword_powers` genişletildi: `len(short_units) == len(powers)` kontrolü.
- Yeni **`test_intword_short`** (38 parametreli durum): tüm birim sembolleri (K→Go), `1.2M`/`3.4B`, negatifler, yuvarlama taşmaları (`999999999→1.0B`), `format` etkileşimi (`%0.3f`→`1.234M`, `%.0f`→`1M`), decillion–googol boşluğu (`10**36→1000.0Dc`) ve `None`/`NaN`/`±Inf`.
- Yeni **`test_intword_short_positional`**: `short`'un pozisyonel kullanımı.

### 3. `README.md`
- Kullanım örneğine `>>> humanize.intword(123455913, short=True)` → `'123.5M'` eklendi.

## Doğrulama
Ortamda pytest yoktu ve `pip install` proxy tarafından engellendi (403), bu yüzden pytest'i çalıştıramadım; yerine **stdlib `doctest` + assert betiği** ile doğruladım:
- `number` modülündeki **60 doctest örneğinin tamamı geçti** (yeni 3 kısa biçim örneği dahil).
- Yeni pytest testlerindeki tüm durumları birebir yansıtan kısa biçim kontrolleri geçti.
- Varsayılan yolun değişmediğini gösteren karşılaştırma (`1.2 million`, `1.0 septillion` taşması, `1000.0 decillion` boşluğu vb.) geçti.

Not: Depoda olmayan `src/humanize/_version.py` için doğrulama sırasında geçici bir stub oluşturdum; bu dosya `.gitignore`'da zaten yer alıyor (build'de hatch-vcs üretir), `git status` temiz. Ayrıca karar gereği kısa semboller (`K/M/B` gibi) çevrilmez (tıpkı `NaN`/`Inf` gibi), ancak sayının kendisi yerel ondalık ayırıcıyı kullanmaya devam eder; bu docstring'de belgelenmiştir. CI'da `pytest` ile de teyit edilmesi tavsiye edilir.