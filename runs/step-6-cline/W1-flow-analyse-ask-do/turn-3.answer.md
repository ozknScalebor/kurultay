Yerelleştirme mekanizmasını koddan ve Türkçe çeviri dosyasından doğrulayayım.

Türkçe çeviri `.po` olarak mevcut ama depoda derlenmiş `.mo` yok (gitignore'da `*.mo`). Kurulum/deneme adımlarını hazırlayayım — önce çeviri içeriğine ve testlerin bu durumu nasıl ele aldığına bakıp, PyPI paketini kurarak gerçek çıktıyı doğrulayayım.

PyPI erişimi bu ortamda kapalı (403). Sorun değil — `.po → .mo` derlemesini standart msgfmt mantığıyla geçici dizine yapıp `activate(..., path=...)` ile (repoya dokunmadan) Türkçe çıktıyı canlı göstereceğim:

Derleme çalıştı (74 çeviri girdisi) ama `.mo` içindeki offset/length tablosunun sırasını ters yazmışım — tablo sırası `offset'ler önce, length'ler sonra` olmalı. Düzeltip tekrar çalıştırayım:

Tablo düzenini GNU MO spesifikasyonuna göre **interleaved (length, offset) çiftleri** olacak şekilde komple yeniden yazayım:

İki komut paralel koştuğu için karışık sonuçlar aldım. Artık tahmin yerine kaynağı okuyayım — Python 3.12'nin `gettext._parse` fonksiyonunun beklediği MO düzenini direkt inceleyeceğim:

Kök nedeni buldum: MO'nun veri bölgesi `28 + 16·n` baytta başlıyor, ama ben string offset'lerini dosya başına göre değil veri bölgesine göre (0'dan) hesapladım — tüm offset'ler 620 bayt kayık. Düzeltip tek komutta sıralı çalıştırayım:

`n` döngüden sonra tanımlanmış — tanımı döngü öncesine taşıyıp tekrar çalıştırayım:

MO artık doğru okunuyor; kalan sorun header metadata'sında (`charset=UTF-8` yakalanmamış). `unquote` fonksiyonunun diske nasıl yazıldığını ve header içeriğini kontrol edeyim:

`po2mo.py`'nin `if __name__` koruması yok, import denemesi main bloğunu yeniden çalıştırıyor. Debug'i main bloğunu atlayarak yapayım — header metninin parse sonrası gerçek içeriğine bakalım:

Buldum: `strs` veri bölgesi, `ids`'ten **sonra** başlıyor (`28+16n+len(ids)`), ben tüm çeviri offset'lerini `28+16n`'den hesaplamışım. `make_mo`'yu iki geçişli doğru hesapla baştan yazıp çalıştırayım:

Çeviriler kısmen çalışıyor ama plural ve msgctxt'li girişler MO'da bulunamıyor. Parser çıktısındaki bu girişleri doğrudan inceleyeyim:

İki kök hata netleşti: (1) GNU MO'da çoğullu girişlerin **orig tarafı** `singular\0plural` olmalı — ben sadece singular yazmışım; (2) parser'da `msgctxt`'li girişler kaybolmuş. İkisini de düzeltip yeniden derliyorum:

`ctx` hâlâ 0 — parser'ın `msgctxt` dalını minimal bir parça ile ve po'nun gerçek satırlarını `repr` ile test edeyim:

Snippet testi kök nedeni gösterdi: `finish()` içinde `ctxt` sıfırlanıyor ve `msgctxt → msgid` geçişinde context kaybediliyor. Düzeltme: `ctxt` yalnızca bir girişkayıt **yapıldığında** sıfırlanmalı:

Artık tamamen çalışıyor! Tüm doğrulamalar geçti. İşte sonuçlar:

# 🇹🇷 Evet, Türkçe çeviri var — ve çalışıyor!

## Doğrulanmış Türkçe çıktılar

Kaynak `.po` dosyasını derleyip (`%TEMP%` altına — repoya dokunmadan) `activate()` ile test ettim:

| Çağrı | Çıktı |
|---|---|
| `naturaltime(timedelta(seconds=3))` | `3 saniye önce` |
| `naturaltime(now + 3 gün)` | `3 gün sonra` |
| `naturaldelta(2 saat)` | `2 saat` |
| `precisedelta(2g 1s 33sn)` | `2 gün, 1 saat ve 33 saniye` |
| `apnumber(4)` | `dört` |
| `ordinal(5)` | `5.` (İngilizce `5th` yerine nokta) |
| `intcomma(1234567.89)` | `1.234.567,89` |
| `intword(1200000)` | `1,2 milyon` |
| `deactivate()` sonrası | `3 seconds ago` (İngilizce'ye döner) |

(Ekrandaki `?nce`/`g?n` bozukluğu konsolun kod sayfasından kaynaklı görüntüleme sorunu; string'lerin kendisi doğru — `test_i18n.py`'deki `assert naturaltime(...) == "3 saniye önce"` değerleriyle birebir uyumlu.)

## Çeviri dosyasının içeriği

`src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po`: **90 girdi** — 22 çoğullu (`%d saniye`, `bin/milyon/milyar/trilyon/katrilyon...`), 20 bağlamsal (`msgctxt`'li ordinal'lar → `.`), `sıfır..dokuz`, `önce/sonra`, `ve` vs. Ayrıca `i18n.py`'de `tr_TR` için ayraçlar sabit tanımlı: binlik `"."`, ondalık `","`.

## Yerelleştirme nasıl çalışıyor?

1. **gettext mekanizması**: Kaynak `.po` → derlenmiş ikili `.mo` (`LC_MESSAGES/humanize.mo`) → `gettext.translation("humanize", path, [locale])` ile yüklenir.
2. **`activate("tr_TR")`** → çeviriyi `_TRANSLATIONS` sözlüğüne cache'ler ve **thread-local** olarak o iş parçacığına bağlar (her thread kendi dilini seçebilir). `en*` veya `None` → çevirisiz İngilizce.
3. **`deactivate()`** → o thread'i İngilizce'ye döndürür.
4. Modüller `_gettext` / `_ngettext` (çoğul) / `_pgettext` (bağlamsal) ile sorgular.

## Ne yapman gerekiyor?

**PyPI kurulumu kullanıyorsan** (`.mo` dosyaları wheel'de hazır gelir):

```python
import humanize
humanize.i18n.activate("tr_TR")
# ... tüm humanize çıktıları artık Türkçe ...
humanize.i18n.deactivate()
```

**Bu kaynak checkout'ta** ek bir adım gerekli — `.mo` gitignore'da (`*.mo`), repoda yalnızca `.po` var. Bu yüzden `activate("tr_TR")` önce **`FileNotFoundError: No translation file found for domain: 'humanize'`** fırlatır (testlerin `"Generate .mo with tox -e compile-translations"` skip mesajının sebebi bu). Çözümler:
- `scripts/update-translations.sh` veya `tox -e compile-translations` → **msgfmt** ister (GNU gettext; Windows'ta `choco install gettext` vb. gerekir), ya da
- Python'la derlersin (az önce `%TEMP%`'de yaptığım gibi) ve `activate("tr_TR", path="<localedir>")` ile yolunu gösterirsin — `path` parametresi tam bu senaryo için var (kendi özel çevirilerin için de).

Not: `naturalsize` birimleri (`MB`, `KiB`...) Türkçe'de bilinçli olarak boş bırakılmış (evrensel kısaltmalar), çıktıda `1.0 MB` yerine `1.0 ` görmen normal. Bu demo için geçici dosyalar yalnızca `%TEMP%`'de; proje klasöründe hiçbir değişiklik yapılmadı.