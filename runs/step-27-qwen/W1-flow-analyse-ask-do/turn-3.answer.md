`i18n.py`'yi ve `tr_TR` çeviri dosyasını inceleyeyim, ayrıca derlenmiş `.mo` katalogları var mı diye bakayım.

`.mo` dosyaları kaynak ağacında yok (derleme ürünü). `tr_TR` çeviri dosyasının içeriğine bakayım.

Çoğul (`msgstr[...]`) girdilerini de kontrol edeyim.

Kaynak koddan ve `tr_TR` kataloğundan doğrulandı. İşte tam resim:

# Yerelleştirme nasıl çalışıyor?

## Mekanizma (`src/humanize/i18n.py`)

1. **`humanize.i18n.activate("tr_TR")`** — o **thread** için yereli ayarlar (`_CURRENT = threading.local()`, i18n.py:20). `gettext.translation("humanize", path, [locale])` ile `locale/tr_TR/LC_MESSAGES/humanize.mo` kataloğunu yükler ve `_TRANSLATIONS` sözlüğünde önbelleğe alır (i18n.py:87-91). Thread-local olduğu için bir thread'de activate etmek diğerlerini etkilemez.
2. **`humanize.i18n.deactivate()`** — varsayılana döner (`NullTranslations` = İngilizce aynen geçer).
3. Kaynak dil İngilizce; `activate(None)` veya `"en"` ile başlayan her şey çeviriye gitmez (i18n.py:82-85).
4. `time.py` / `number.py` / `filesize.py` içindeki tüm kullanıcıya görünür dizgeler `_gettext` / `_ngettext` / `_pgettext` sarmalayıcılarından geçer; çoğul kararını `.po` başlığındaki `Plural-Forms` verir.
5. **Sayı ayraçları gettext dışıdır**: `intcomma`/`intword`, `thousands_separator()` / `decimal_separator()`'a bakar; bunlar i18n.py:26-44'teki sabit sözlüklerden okunur — `tr_TR` için binlik `"."`, ondalık `","`.
6. Kendi çevirinizi kullanmak için `activate("xx_XX", path="...")` ile özel bir locale dizini verebilirsiniz. Bulunamayan locale → `FileNotFoundError`.

## Türkçe çevirisi var mı? — Var ve oldukça eksiksiz

`src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` (458 satır, Emre Çintay 2017 / Furkan Kalkan 2023 çevirisi):

- **Sayı adları**: sıfır, bir … dokuz (`apnumber` için)
- **intword birimleri**: bin, milyon, milyar, trilyon, katrilyon, kentilyon … desilyon
- **Zaman birimleri**: `%d saniye`, `%d dakika`, `bir saat`, `bir gün`, `%d ay`, `%d yıl`…
- **naturaltime ekleri**: `%s ago` → `%s önce`, `%s from now` → `%s sonra`, `now` → `şimdi`
- **naturalday**: bugün / yarın / dün
- **precisedelta bağlacı**: `%s and %s` → `%s ve %s`
- Dosya boyutu kısaltmaları (kB, MB, KiB…) bilinçli olarak boş bırakılmış — evrensel kabul ediliyorlar.
- İlginç bir çeviri kararı: `a moment` → `bir saniye`; `.po` içinde çevirmen notu var: *"biraz" suffix'siz tuhaf durduğu için*.

Örnek kullanım:

```python
import datetime as dt
import humanize

humanize.i18n.activate("tr_TR")
humanize.naturaltime(dt.timedelta(seconds=3))   # '3 saniye önce'
humanize.intword(1_200_000)                      # '1,2 milyon'
humanize.intcomma(1_234_567.89)                  # '1.234.567,89'
humanize.i18n.naturalday(dt.date.today())        # 'bugün'
humanize.i18n.deactivate()                       # İngilizce'ye dön
```

## Dikkat: bu kaynak ağacında `.mo` yok

gettext çalışmak için **derlenmiş `.mo`** ister; repoda yalnızca `.po` kaynakları var. `.mo` bir **derleme ürünü** (`pyproject.toml`: `build.artifacts = ["*.mo"]`) — `pip install humanize` ile kurulan pakette wheel içinde hazır gelir, orada sorun yok.

Ancak **bu kaynak ağacından** (build'siz) çalıştırırsanız `activate("tr_TR")` → `FileNotFoundError: No translation file found for domain: 'humanize'` fırlatır. Çözüm ya paketi derlemek (`python -m build` / `pip install -e .`) ya da `msgfmt` ile `.po` → `.mo` derlemek (`scripts/update-translations.sh` bunu yapar; gettext araçları ister, Windows'ta bash betiği). Bu makinede gettext araçları kurulu değil ve kurulum yapmamıza izin yok — o yüzden yerel doğrulamada i18n'i çalıştıramıyoruz; CI'da pytest bunu kapsıyor.

Küçük bir not: dosyadaki `Plural-Forms: nplurals=2; plural=(n != 1);` Türkçe dilbilgisi için aslında tek çoğul biçimi yeterli olurdu, ama çevirmen her iki formu da aynı çeviriyle doldurduğu için pratikte bir sorun yaratmıyor.