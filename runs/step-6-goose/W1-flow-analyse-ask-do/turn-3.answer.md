Türkçe çeviriyi ve yerelleştirme mekanizmasını kontrol ediyorum:

Önemli bir detay yakaladım: `tr_TR` klasöründe **sadece `humanize.po` var, derlenmiş `.mo` yok**. Durumu doğrulayıp Türkçe çevirinin içeriğine bakayım:

Konsol kodlaması cp1252 olduğu için UTF-8 çıktı ayarlayıp tekrar deniyorum:

`tr_TR` dosyası mevcut ✅. Şimdi hangi ifadelerin çevrildiğine ve plural (çoğul) kurallarına bakayım:

Tek satır kısıtı var — analizi betik dosyası olarak repo dışına (repo'nun bir üst klasörüne) yazıp çalıştırıyorum:

Mutlak yol kullanayım:

46 kayıt çevrilmiş, ~43 kayıt boş görünüyor. Hangileri çevrilmemiş kontrol edeyim — bu kritik, çünkü gettext boş çeviride İngilizce'ye düşer:

Dikkat: parser'ım `msgid_plural`'ı (çoklu formları) atlıyor olabilir. Ham dosyadan kontrol edeyim:

Parser düzeltmesi gerekiyor — çoğul girişleri (`msgid_plural`, `msgstr[0]`, `msgstr[1]`) da doğru işleyeyim:

Çeviri aslında iyi durumda: **67 kayıt çevrilmiş**, çevrilmeyen 22 kayıt yalnızca dilden bağımsız birim kısaltmaları (kB, MB, KiB...) ve `%d Byte` çoğulu. Şimdi asıl gösteri için `.mo` derlemesi gerekiyor. Önce ayraç mekanizmasına bakıp sonra derleyip Türkçe çıktıyı test edeyim:

`tr_TR` her iki ayraç haritasında da tanımlı (`.` binlik, `,` ondalık) ✅. Şimdi `.po`'yu geçici `.mo`'ya derleyip Türkçe çıktıyı canlı test edeceğim — derleme repo dışına yapılacak (`.mo` zaten gitignored build artifact'ı):

Yol hesabı hatalı — düzeltiyorum:

Yol `..\humanize` olmalı:

Çalıştı! İki küçük sürpriz var (`naturalsize` birimsiz kaldı, `natural_list` İngilizce kaldı) — ikisini de kaynaktan doğrulayayım:

# 🇹🇷 Türkçe Çıktı ve Yerelleştirme

## Evet, Türkçe çevirisi var ✅

`src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` — çevirmen: Furkan Kalkan. **67/89 kayıt çevrilmiş**; çevrilmeyen 22 kayıt yalnızca dilden bağımsız birim kısaltmaları (`kB`, `MB`, `KiB`...) ve `%d Byte(s)`.

## Yerelleştirme Nasıl Çalışıyor?

```
i18n.py (gettext tabanlı)
├── activate("tr_TR")  → thread-local ayar (her iş parçacığı kendi dilinde!)
├── deactivate()       → İngilizce'ye dön
├── _gettext / _ngettext / _pgettext  → tüm modüller bunları kullanır
├── thousands_separator() → tr_TR: "."   (sabit sözlük, çeviri değil)
└── decimal_separator()   → tr_TR: ","
```

**Dosya zinciri:** `<path>/<locale>/LC_MESSAGES/humanize.po` (kaynak) → derleme → `humanize.mo` (çalışma anında gereken ikili katalog). `activate()` yalnızca **`.mo` arar**; `en*` ile başlayan diller kısa devre yapar (çevirisiz). Katalog iş parçacığı başına önbelleklenir (`_TRANSLATIONS`).

## Canlı Test Sonucu (az önce çalıştırdım)

Bu kaynak kopyada **`.mo` derlenmemiş** olduğundan `activate("tr_TR")` → `FileNotFoundError` verdi. `.po`'yu geçici olarak repo dışında derleyip test ettim:

| Çağrı | Türkçe çıktı |
|---|---|
| `naturaltime(3sn)` | `3 saniye önce` |
| `naturaldelta(45 gün)` | `bir ay` |
| `precisedelta(2sa 30dk)` | `2 saat ve 30 dakika` |
| `naturalday(dün)` | `dün` |
| `intcomma(1234567.89)` | `1.234.567,89` ← TR ayraçları |
| `intword(1200000)` | `1,2 milyon` |
| `intword(12345591313)` | `12,3 milyar` |
| `ordinal(3)` | `3.` |
| `apnumber(4)` | `dört` |

## 💡 Sizin İçin Pratik Yol

**En kolayı** — paketi PyPI'dan kurun (wheel'de `.mo` dosyaları **hazır gelir**, derleme gerekmez):

```python
import humanize
humanize.i18n.activate("tr_TR")
print(humanize.naturaltime(dt.timedelta(seconds=3)))   # '3 saniye önce'
humanize.i18n.deactivate()                              # İngilizce'ye dön
```

**Bu kaynak kopyada çalıştırmak isterseniz:**
1. `pip install -e .` → hatch build `.mo`'ları derleyip paketler, **veya**
2. `scripts/update-translations.sh` (Windows'ta gettext `msgfmt` gerekir), **veya**
3. Derlenmiş kataloğu hazır tuttum: `D:\a\_temp\run-work\humanize\_tr_demo\locale\` → `activate("tr_TR", path=r"D:\...\_tr_demo\locale")`

## ⚠️ Testte Yakaladığım 3 Quirk

1. **`naturalsize(1_000_000)` → `'1.0 '`** — birim kayboluyor! `tr_TR.po`'da `MB` vb. girişlerin `msgstr`'si **boş** ve Python'un gettext'i boş çeviriyi olduğu gibi döndürüyor (`filesize.py:72` `_(suffix[exp-1])`). Bu, pip ile kurulu paketi kullanan Türkçe kullanıcıların da yaşadığı gerçek bir hata. Çözüm: po'da o girişleri doldurmak (ya da tamamen çıkarmak) ve yeniden derlemek.
2. **`natural_list` hiç yerelleştirilmemiş** — `lists.py`'da `'and'` sabit kodlanmış, gettext çağrısı yok (`'Elma, Armut and Kiraz'`). `"ve"`'yi görmek için `lists.py`'ın `_()` kullanması gerekir.
3. **Plural kuralı İngilizce stili** — po başlığında `plural=(n != 1)` yazıyor; Türkçe CLDR standardı `(n > 1)`'dir. Pratikte çıktıyı değiştirmiyor ama kozmetik bir eksik.

*Durum: repo hiç değiştirilmedi (geçici `_version.py` stub'ı finally bloğunda otomatik silindi); derleme çıktıları repo dışındaki `_tr_demo` klasöründe duruyor — isterseniz silebilirim veya `.mo`'yu repo'ya kopyalayıp sorunu düzeltebilirim.*