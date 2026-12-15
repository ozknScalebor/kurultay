Türkçe yerelleştirmenin durumunu ve `i18n` mekanizmasını kontrol edeyim: `tr_TR` dizinindeki çeviri dosyalarına ve `i18n.py`'ye bakacağım.

Önemli bir ayrıntı yakaladım: `tr_TR` klasöründe yalnızca `humanize.po` var, derlenmiş `humanize.mo` **yok**. Bunu doğrulayıp Türkçe çevirinin içeriğine bakayım.

Çeviri dosyasında dolu `msgstr` satırlarına bakayım — Türkçe çevirilerin kendisini görmek için.

İlk sonuç şaşırtıcı — dosyanın tamamında dolu bir `msgstr` bulunamadı. Türkçe kelimeler var mı diye direkt bakayım:

Türkçe çeviri gerçekten var (zaman birimleri, "önce", "şimdi", "bugün" çevrilmiş; my önceki regex boş satırları aramıştı). Şimdi kritik noktayı doğrulayayım: repoda derlenmiş `.mo` dosyası var mı ve `.mo`'suz activation ne yapıyor?

Doğrulandı: repoda hiçbir yerde `.mo` yok (`.gitignore`'da `*.mo` var; `msgfmt` ile build sırasında derleniyor ve `build.artifacts = ["*.mo"]` sayesinde pakete dahil ediliyor). Şimdi bu davranışı canlı doğrulayayım: `.mo`'suz activation'ın hata verdiğini ve derlenmiş `.mo` ile Türkçe çıktının geldiğini göstereceğim (geçici betik, sonunda silinecek).

Doğrulama tamam. Yardımcı betiği ve geçici `.mo` dizinini temizleyeyim:

Doğrulama tamamlandı, geçici dosyalar silindi. Özet:

## Nasıl çalışıyor?

`humanize.i18n` gettext üzerine kurulu (`src/humanize/i18n.py`):

- **`activate("tr_TR")`** → o thread için çeviriyi açar; `deactivate()` geri kapatır. Thread-local olduğu için başka thread'leri etkilemez.
- Kaynak koddaki `_gettext` / `_ngettext` (çoğul) / `_pgettext` (bağlamlı) çağrıları, `locale/<yerel>/LC_MESSAGES/humanize.mo` ikili kataloğundan karşılık bulur.
- `en` ile başlayan yerel ayarlar hiç aktive edilmez (İngilizce zaten `msgid`'lerin kendisi).
- **Sayı ayraçları gettext'ten gelmez**: `intcomma`/`intword`'daki binlik/ondalık ayracı `i18n.py` içindeki hardcoded `_THOUSANDS_SEPARATOR`/`_DECIMAL_SEPARATOR` dict'lerinden gelir (sadece 7 dil tanımlı; `tr_TR` ikisinde de var: `.` ve `,`).
- Kendi çeviriniz için: `activate("xx_XX", path="kendi/locale/dizininiz/")`.

## Türkçe çevirisi var mı?

**Var ve gerçek bir çeviri** — `src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` (Emre Çintay 2017, Furkan Kalkan 2023):

```po
msgid "%d minute"      → "%d dakika"
msgid "%d year"        → "%d yıl"
msgid "%s ago"         → "%s önce"
msgid "now"            → "şimdi"
msgid "today"          → "bugün"
"million"/"billion"    → "milyon"/"milyar"
```

Dosya boyut birimleri (kB, MB…) bilinçli olarak çevrilmemiş — her dilde `kB` gibi kalıyor.

## Kritik detay: repoda `.mo` yok

- Repoda yalnızca **kaynak `.po`** var; derlenmiş `.mo` dosyaları `.gitignore`'da (`*.mo`) ve build sırasında `msgfmt` ile derlenip (`scripts/update-translations.sh`) `build.artifacts = ["*.mo"]` sayesinde PyPI paketine dahil ediliyor.
- Yani **`pip install humanize` ile kurduysanız** `activate("tr_TR")` kutudan çalışır.
- **Bu kaynak ağaçtan** kullanmaya çalışırsanız `.mo` olmadığı için hata alırsınız — bunu doğruladım:
  ```
  FileNotFoundError: [Errno 2] No translation file found for domain: 'humanize'
  ```
- Kaynak ağaçtan çalıştırmak isterseniz önce `msgfmt` ile derlemeniz gerekir (`msgfmt -o humanize.mo humanize.po`); bu makinede gettext araçları kurulu değil ve kurulum da proje kuralları gereği bana kapalı.

## Kanıt: `.mo` derlendiğinde Türkçe akıyor

Küçük bir test `.mo`'su derleyip (repo'daki `.po`'dan alınan dizgilerle) doğruladım:

```
naturaldelta(180 s)  -> 3 dakika
naturaldelta(60 s)   -> bir dakika
naturaldelta(1001 s) -> 17 dakika
naturaltime(180 s)   -> 3 dakika önce
intcomma(1234567.89) -> 1.234.567,89      ← ayraçlar da yerelleşti
deactivate sonrası    -> 3 minutes
```

**Özet:** Sizde çalışması için tek şart, humanize'ın `.mo` dosyalarıyla birlikte kurulu olması (pip kurulumunda bu hazır). `from humanize.i18n import activate; activate("tr_TR")` demeniz yeterli. Bu test sırasında projede hiçbir dosya değişmedi; yardımcı betik ve geçici `.mo` silindi.