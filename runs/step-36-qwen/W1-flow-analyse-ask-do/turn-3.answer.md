`i18n.py`'yi ve Türkçe çeviri dosyasını inceleyip size tam olarak nasıl çalıştığını göstereceğim.

Türkçe çevirisi var; bir de `.mo` dosyalarının durumunu (derlenmiş katalog) netleştirmek için `.gitignore` ve `tox.ini`'ye bakıyorum.

Evet, Türkçe çevirisi var ve kullanımı tek satır. İşte tam tablo:

## Kullanımı

```pycon
>>> import humanize
>>> import datetime as dt
>>> _ = humanize.i18n.activate("tr_TR")   # bu thread için Türkçeyi açar
>>> humanize.naturaltime(dt.timedelta(seconds=3))
'3 saniye önce'
>>> humanize.intword(1_200_000)
'1,2 milyon'
>>> humanize.intcomma(1_234_567.89)
'1.234.567,89'
>>> humanize.i18n.deactivate()            # varsayılan İngilizceye döner
```

## Yerelleştirme nasıl çalışıyor (`src/humanize/i18n.py`)

- **Gettext tabanlı:** Standart kütüphanedeki `gettext` modülü kullanılıyor; çeviriler `src/humanize/locale/<yerel>/LC_MESSAGES/humanize.po` (kaynak) → `.mo` (derlenmiş) dosyalarında.
- `activate(locale, path=None)` çeviriyi yükler ve **thread-local** olarak saklar (`_CURRENT`) — her thread kendi dilini seçebilir. Varsayılan arama yolu paketin kendi `locale/` klasörü; `path=` parametresiyle kendi çeviri klasörünüzü de verebilirsiniz.
- `activate(None)` veya `"en"` ile başlayan her şey çeviriyi kapatır (İngilizce zaten kaynak dil). Bulunamayan locale `FileNotFoundError` fırlatır.
- Fonksiyonlar `_gettext`/`_ngettext`/`_pgettext` üzerinden çevrilir; çoğul seçimi `.po` başlığındaki `Plural-Forms` kuralıyla yapılır.
- **Sayı ayraçları gettext'ten gelmez:** `thousands_separator()` ve `decimal_separator()`, `i18n.py`'de sabit sözlüklerle tanımlı. `tr_TR` için binlik `"."`, ondalık `","` — bu yüzden `intcomma(1_234_567.89)` → `'1.234.567,89'` olur.

## Türkçe çevirinin kapsamı (`locale/tr_TR/LC_MESSAGES/humanize.po`)

2017'de Emre Çintay, 2023'te Furkan Kalkan tarafından çevrilmiş; kapsamlı:

- **Zaman:** tüm birimler (`saniye`, `dakika`, `saat`, `gün`, `ay`, `yıl`), `"a moment" → "bir saniye"` (çevirmen notuyla gerekçelendirilmiş), `"%s ago" → "%s önce"`, `"%s from now" → "%s sonra"`, `bugün/dün/yarın/şimdi`, `"%s and %s" → "%s ve %s"` (`precisedelta` listelerini birleştiren ifade).
- **Sayılar:** `apnumber` için `sıfır`…`dokuz`, `intword` ekleri `bin, milyon, milyar, trilyon, katrilyon, kentilyon…`.
- **Sıra sayıları:** İngilizce `"st/nd/rd/th"` ekleri Türkçede `"."` (yani `ordinal(1)` → `"1."`).
- **Dosya boyutları bilinçli boş:** `kB`/`MB` gibi birimler `msgstr ""` — gettext msgid'ye düşer, yani uluslararası standart olarak kalır.

## Önemli pratik not

`.mo` dosyaları **git'te yok** — `.gitignore`'da `*.mo` var; bunlar derleme çıktısı ve pip wheel'ine otomatik girer (`build.artifacts = ["*.mo"]`).

- **`pip install humanize` ile kurulu pakette:** `activate("tr_TR")` doğrudan çalışır, ek bir şey gerekmez.
- **Bu kaynak ağacında çalıştıracaksanız:** önce katalogları derlemek gerekir (`tox -e compile-translations`, yani `pybabel compile --directory src/humanize/locale --domain humanize`; test env'leri de bunu `commands_pre` ile otomatik yapar). Derlemeden `activate` çağırırsanız `FileNotFoundError: No translation file found for domain: 'humanize'` alırsınız. Bu makinede paket kurulumu yasak olduğu için burada canlı demo yapamıyorum, ama README'deki tr_TR örnekleri doctest olarak CI'da doğrulanıyor.

Özet: **`pip install humanize` sonrası tek satır — `humanize.i18n.activate("tr_TR")` — Türkçe çıktı için yeterli.**