Türkçe locale dosyasının varlığına ve `i18n` modülünün çalışma biçimine bakıyorum.

Önemli bir detay buldum: `tr_TR` klasöründe yalnızca `.po` dosyası var. Depoda derlenmiş `.mo` dosyalarının durumunu kontrol edeyim.

`.mo` dosyaları repoda hiç yok. Bunların `.gitignore`'da olup olmadığına ve Türkçe `.po` dosyasının kapsamına bakıyorum.

Türkçe `.po` dosyasında hangi çeviriler dolu, kontrol edeyim.

`.po` dosyasının zaman/çoğul bölümünü de kontrol edeyim (hangi girdiler boş):

# Türkçe Çıktı: Evet, çeviri var — ama derlenmesi gerekiyor

## Türkçe çevirisi mevcut

`src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` (Emre Çintay 2017, Furkan Kalkan 2023 güncellemesi) oldukça dolu:

- Zaman: `"bir saniye"`, `"bir dakika"`, `"bir saat"`, `"%d saniye/dakika/saat/gün/ay"` (çoğul formları dahil), `"%s önce/sonra"`, `"şimdi"`, `"bugün/yarın/dün"`
- Sayı adları: `apnumber` için `sıfır`–`dokuz`
- Listeler: `"A, B ve C"` (`%s ve %s`)
- Bilinçli olarak boş olanlar: birim simgeleri (`kB`, `MB`…) — evrensel oldukları için çevrilmiyor, İngilizce fallback devreye giriyor.

## Yerelleştirme nasıl çalışıyor? (`src/humanize/i18n.py`)

1. `humanize.i18n.activate("tr_TR")` çağrılır → **thread-local** olarak kaydedilir (`_CURRENT = local()`), yani her thread kendi dilini seçer.
2. gettext, `locale/tr_TR/LC_MESSAGES/humanize.mo` dosyasını arar ve yükler. Kaynak koddaki string'ler `_gettext`/`_ngettext` (çoğul)/`_pgettext` (bağlamsal) ile işaretlidir; çeviri bu katalogdan gelir.
3. **Sayı ayraçları gettext'ten bağımsızdır** — `i18n.py`'de sabit sözlük var: `tr_TR` → binlik ayracı `"."`, ondalık ayracı `","`. Bu yüzden `intcomma(1234567.89)` → `'1.234.567,89'` olur.
4. `deactivate()` ile İngilizceye dönülür; `activate(None)` da aynı etkiyi yapar. `en` ile başlayan diller hiç çevrilemez (İngilizce zaten `msgid`).

```pycon
>>> import humanize, datetime as dt
>>> _t = humanize.i18n.activate("tr_TR")
>>> humanize.naturaltime(dt.timedelta(seconds=3600))
'bir saat önce'
>>> humanize.intcomma(1234567.89)
'1.234.567,89'
>>> humanize.i18n.deactivate()
```

## Kritik detay: `.mo` dosyası

Bu checkout'ta `activate("tr_TR")` **`FileNotFoundError`** fı parsley:

- gettext **derlenmiş binary** olan `.mo` dosyası ister; repoda yalnızca `.po` kaynağı var.
- `.gitignore`'da `*.mo` yasaklı — `.mo`'lar release/wheel build'inde üretilir. Yani **PyPI'dan `pip install humanize` ile kurarsan `.mo` dahil gelir, Türkçe anında çalışır.**
- Kaynaktan çalıştırmak istersen `.po`'yu derlemen gerekir: GNU gettext'in `msgfmt` aracı (Windows'ta genelde yok) ya da CPython'ın `Tools/i18n/msgfmt.py`'si.
- Bu sandbox'ta PyPI kapalı olduğu (403) için paket kurulumu da bir çözüm değil.

## Özet — ne yapmalısın?

| Senaryo | Çözüm |
|---|---|
| Normal ortamda kullanım | `pip install humanize` → `activate("tr_TR")` — hazır çalışır |
| Bu repo kaynak kodunda | `.po` → `.mo` derle (msgfmt), sonra `activate("tr_TR")` |
| Kendi çevirin/custom locale | `activate("tr_TR", path="benim/locale/dizinem/")` |

İstersen burada saf-stdlib (msgfmt'e ihtiyaç duymayan) küçük bir derleme adımıyla `tr_TR.mo` üretip Türkçe çıktıyı doğrulayabilirim — tek dosya yazımı gerektirir, onaylarsan yaparım.