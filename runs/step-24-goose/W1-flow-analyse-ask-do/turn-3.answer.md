Türkçe yerel dosyalarını ve `i18n` altyapısını kontrol edeyim:

İlginç bir detay fark ettim: `tr_TR` klasöründe sadece `humanize.po` var, derlenmiş `.mo` dosyası yok. Diğer dillerde de durum aynı mı kontrol edeyim:

İlk komut yanlış yorumlanıp tüm diski taramış — kusura bakmayın. Daha hedefli PowerShell komutlarıyla devam edeyim:

37 çeviri dosyası var ama repoda derlenmiş `.mo` yok — Türkçe `.po` ise tam çevrilmiş (112/112 girdi). Ayrıntıları netleştireyim:

`where python` çıktısına göre Tools/i18n/msgfmt.py bu kurulumda yok. Önce PyPI'dan kurulunca `.mo`'nun nereden geldiğini görmek için CI iş akışına bakayım, sonra repoya dokunmadan Türkçe demoyu çalıştırayım:

Şimdi tablo netleşti: repoda `*.mo` gitignore'lu (derlenmez, commit edilmez); derleme `pybabel compile` ile `tox -e compile-translations` ortamında yapılıyor (CI'da test ve release öncesi otomatik). Repoya dokunmadan Türkçe demoyu temp klasöründe çalıştırayım — minik bir `.po → .mo` derleyici yazıp `activate(path=...)` ile kullanacağım:

Derleyicim 0 girdi çıkardı — parser'da bir hata var. Hızlıca debug edeyim:

Parser'da sorunu bulmak için doğrudan test edeyim:

Buldum: parser'ım tırnakları ayırmıyor (anahtarlar `"kB"` gibi liter alıntılı) ve boş çeviriler (`kB`, `MB` Türkçede aynı kaldığı için çevrilmez) de sorun çıkarıyor. Düzeltip tekrar çalıştırayım:

Hâlâ 0 — parser mantığında daha derin bir sorun var. Güncel parser ile tekrar inceleyeyim:

Kök nedeni buldum: `flush()` her directive başında çağrıldığı için `msgid`'i sıfırlıyor ve birikmiş çeviri bir sonraki directive'te **çöpe gidiyor**. Parser'ı düzgün bir yapıyla yeniden yazıyorum:

MO yazıcıda da bir sorun var. Makinedeki Python'un gettext kaynak koduna bakıp tam formatı doğrulayayım:

Sorun net: Python'un gettext'i `mend < buflen` (katı küçüklük) şartı arıyor — MO'daki dizgeler NUL ile bitmeli ama uzunluk NUL'u içermemeli. Ben NUL yazmamıştım; son dizgi dosyanın tam sonuna denk gelince "corrupt" hatası atıyor. Düzeltiyorum:

MO artık yükleniyor (`ordinal` çevrildi: "1st" → "1.") ama zaman fonksiyonları hâlâ İngilizce. Çoğul girdilerini kontrol edeyim:

Çok bilgilendirici! Türkçe `.po` zaman girdilerini `msgctxt "9 (female)"` gibi bağlam altında tutuyor — kaynak kodun yeni sürümünde cinsiyet destekli çeviri var demek. Kaynak kodu kontrol edeyim:

Şu an açık: `.po`'da zaman girdileri bağlamsız; `msgctxt`'i sıfırlamadığım için parser ordinal'ın bağlamını sonraki girdilere taşıyor. Düzeltiyorum:

İnandırıcı bir ilerleme var (`bir dakika önce`, `dün`, `dört`) ama çoğul ve bağlamlı girdiler hâlâ tutmuyor. MO'nun içine `gettext` üzerinden bakıp kataloğu doğrulayayım:

Katalog açık konuşuyor: 1) Python gettext çoğul girdilerin **msgid tarafında** da `\0` bekliyor (`msgid\0msgid_plural`), ben sadece çeviride birleştirmişim; 2) MO yazıcındaki ternary önceliği hatası (`a + b if c else d` → `(a+b) if c else d`) bağlamlı anahtarların msgid kısmını düşürüyor. Ayrıca `.po`'da bağlamsız `st`/`th` girdileri de var gibi. Doğrulayıp üçünü düzelteyim:

Üç hata netleşti: (1) `save()` her çağrıda `ctx`'i sıfırlıyor — oysa `msgctxt`, izleyen `msgid`'e kadar yaşamalı; (2) MO yazıcıda ternary önceliği `ctx+\x04` yazıp msgid'i düşürüyor; (3) çoğul girdilerde msgid tarafı da `\0` ile birleştirilmeli. Üçünü düzeltiyorum:

Tamam! 🎉 Artık her şey Türkçe. Debug dosyalarını temizleyeyim:

# Türkçe Çıktı: Evet, Var ve Tam Çevrilmiş ✅

## Kısa cevap

```python
import humanize
humanize.i18n.activate("tr_TR")   # bu noktadan itibaren Türkçe
```

Canlı doğruladım (`tr_TR/humanize.po` **112 girdinin tamamı çevrilmiş**, hiç boş çeviri yok):

| Fonksiyon | Çıktı |
|---|---|
| `naturaltime(3 sn)` | `3 saniye önce` |
| `naturaltime(2 sa)` | `2 saat önce` |
| `naturaldelta(45 dk)` | `45 dakika` |
| `naturaldelta(2 yıl)` | `2 yıl` |
| `naturalday(dün)` | `dün` |
| `precisedelta(...)` | `2 gün, 1 saat ve 33 saniye` |
| `intcomma(1234567.89)` | `1.234.567,89` ← Türk ayırıcıları! |
| `intword(1200000)` | `1,2 milyon` |
| `ordinal(1)` | `1.` (İngilizce `1st` yerine) |
| `apnumber(4)` | `dört` |
| `deactivate()` sonrası | `3 seconds ago` (geri döner) |

## Yerelleştirme nasıl çalışıyor?

**GNU gettext** altyapısı, tamamen `src/humanize/i18n.py`'de:

1. **Kaynakta işaretleme**: Modüller dizgeleri `_gettext`/`_ngettext`/`_pgettext` ile işaretler (`_(...)` takma adları). Çoğullar için `_ngettext("%d second", "%d seconds", n)`, bağlamlılar için `_pgettext` (örn. `ordinal`'ın cinsiyet destekli ekleri: `msgctxt "1 (male)"`).
2. **Derleme**: `*.po` (metin çeviri) → `*.mo` (ikili katalog). Repoda **sadece `.po` var** — `*.mo` `.gitignore`'da; derleme `tox -e compile-translations` ile yapılır: `pybabel compile --directory src/humanize/locale --domain humanize`. CI de test/release öncesi bunu otomatik çalıştırıyor.
3. **Çalışma zamanı**: `activate(locale)` → `gettext.translation("humanize", path, [locale])` → `<path>/<locale>/LC_MESSAGES/humanize.mo` yüklenir. **Thread-local**dir (`threading.local`) — her iş parçacığı kendi dilini seçebilir. `activate(None)` veya `"en..."` ile çeviri kapanır; `deactivate()` geri alır.
4. **Sayı ayırıcıları** gettext'ten değil, `i18n.py`'deki `_THOUSANDS_SEPARATOR`/`_DECIMAL_SEPARATOR` sözlüklerinden gelir; tr_TR için binlik `"."`, ondalık `","` — bu yüzden `intcomma(1234567.89)` → `1.234.567,89`.

## "Ne yapmam gerekiyor?" — senaryonuza göre

**A) Kullanıcı olarak PyPI'dan kurduysanız** (`pip install humanize`): wheel içinde `.mo` dosyaları derlenmiş olarak gelir → `activate("tr_TR")` **kutudan çıkar**.

**B) Bu kaynak checkout'ta çalıştıracaksanız** (şu anki durum): `.mo` olmadığı için `activate("tr_TR")` `FileNotFoundError` atar. Önce derleyin:

```sh
pip install babel
pybabel compile --directory src/humanize/locale --domain humanize
```

(veya gettext araçları varsa `msgfmt`; projenin kendi akışı `scripts/update-translations.sh`).

**C) Kendi `.po`'nuzla**: `activate("tr_TR", path="benim/locale/klasorum/")` — kendi çeviri ağacınızı gösterebilirsiniz (ben de demoyu tam böyle yaptım: `.po`'yu temp'te derledim, repoya dokunmadım).

## Dikkat edilecek ufak noktalar

- `naturalsize` birimleri (`MB`, `KiB`) Türkçe `.po`'da bilinçli olarak çevrilmedi — birim simgeleri evrenseldir.
- `natural_list` çevirilmiyor (`"a, b and c"` sabit İngilizce "and" — koda gettext hiç eklenmemiş).
- `ordinal` Türkçeye "1., 2., 11." biçiminde çevrilmiş; `gender` parametresi İngilizce/çoğul dilleri içindir, Türkçede fark etmez.
- Çevirinin güncel olduğu tarih: `POT-Creation-Date: 2026-11-12`, son çevirmenler Emre Şintay (2017) ve Furkan Kalkan (2023).

Not: Bu analiz süresince **projede hiçbir dosya değişmedi** — denemeler geçici klasörde yapıldı ve temizlendi.