Türkçe çevirinin varlığını ve i18n mekanizmasını kontrol edeyim.

`tr_TR` mevcut. Türkçe kataloğun içeriğine bakayım.

İlginç bir detay: `tr_TR` klasöründe sadece `humanize.po` var, derlenmiş `humanize.mo` yok. gettext'in `.mo` istediğini biliyorum; `.mo`'un nasıl üretildiğini kontrol edeyim.

`.mo` dosyaları gitignore'lu — derlenmeleri gerekiyor. Türkçe kataloğun içeriğine bir göz atayım.

Çevrili girdilere bakayım (boş olmayan `msgstr`'ler).

Türkçe kataloğun zaman bölümünü de tam göreyim.

`msgstr[0]`/`msgstr[1]` satırlarını ilk aramam kaçırmış — çoğul girdiler çevrilmiş. 253–341 arasını da göreyim.

Evet, Türkçe çeviri mevcut ve oldukça eksiksiz. İşte tam durum:

## Türkçe çeviri var mı?

Var: `src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` (UTF-8, son çeviri 2023). Kapsam:

- **Zaman**: tüm birimler — `%d saniye`, `%d dakika`, `%d saat`, `%d gün`, `%d ay`, `%d yıl`, `%d milisaniye`, `%d mikrosaniye`; `"a moment"` → `"bir saniye"` (çevirmenin gerekçeli bir tercihi: Türkçede "biraz" tek başına süre ifadesi olmuyor), `"%s ago"` → `"%s önce"`, `now/today/tomorrow/yesterday` → `şimdi/bugün/yarın/dün`
- **Sayılar**: `intword` kelimeleri — `bin, milyon, milyar, trilyon, katrilyon...`; `apnumber` — `sıfır`…`dokuz`; `ordinal` → `"."` (yani `ordinal(3)` → `"3."`)
- **Listeler**: `"%s and %s"` → `"%s ve %s"`
- **Boş bırakılanlar** (İngilizce'ye düşer): dosya boyutu birimleri (`kB`, `MB` — bilinçli; evrensel semboller) ve `"%d Byte(s)"`

## Yerelleştirme nasıl çalışıyor?

gettext tabanlı, harici bağımlılık yok:

1. Kaynak kodda İngilizce metinler `_("...")` / `_ngettext(tekil, çoğul, n)` sarmalayıcılarıyla işaretli (`src/humanize/i18n.py:103-145`)
2. `activate("tr_TR")` → `gettext.translation("humanize", path, ["tr_TR"])` ile `locale/tr_TR/LC_MESSAGES/humanize.mo` yüklenir ve **thread-local** olarak aktifleşir — her thread farklı dil seçebilir
3. `deactivate()` İngilizce'ye döndürür; `en*` ile başlayan locale'ler hiç çevrilmz (İngilizce zaten msgid)
4. Sayı ayraçları gettext dışı, i18n.py'deki ayrı sözlüklerden gelir: `tr_TR` için binlik `"."`, ondalık `","`

## Ne yapman gerekiyor?

**PyPI'dan kurduysan** (`pip install humanize`): hiçbir şey. Wheel'de derlenmiş `.mo` dosyaları gelir; direkt:

```python
import humanize
humanize.i18n.activate("tr_TR")
humanize.naturaldelta(dt.timedelta(seconds=120))   # '2 dakika'
humanize.intcomma(1_234_567.89)                     # '1.234.567,89'
```

**Bu kaynak ağacında** ise bir engel var: `.mo` dosyaları gitignore'lu (`*.mo`), depoda sadece `.po` kaynakları duruyor. Derlenmemiş `.mo` ile `activate("tr_TR")` şunu fırlatır:

```
FileNotFoundError: [Errno 2] No translation file found for domain: 'humanize'
```

Derlemeye resmî yol `tox -e compile-translations` (pybabel kullanıyor, `tox.ini:53-58`) veya `msgfmt`. Yalnız bu ortamda pip/PyPI kapalı olduğu için pybabel kurulamaz; msgfmt de Windows'ta genelde yok. İstersen saf Python'la `.po` → `.mo` derleyen küçük bir betik yazıp Türkçe çıktıyı burada canlı doğrulayabilirim — dosya gitignore'lu olduğu için çalışma ağacını kirletmez. Alternatif: kendi çevirilerin varsa `activate("tr_TR", path="...")` ile kendi `.mo` dizinini gösterebilirsin.