`i18n.py` modülünü ve Türkçe çeviri dosyasını inceleyeyim.

Türkçe çeviri var. Kaç dizinin çevrilmiş olduğuna ve örnek çevirilere bakayım.

Çeviri dosyasında çevrilmiş dizilere baktım. Şimdi `.mo` derleme durumunu ve canlı bir deneme yapayım.

`babel` de `msgfmt` de yok, paket kurulu değil — internetten bir şey kuramayacağım için `.po → .mo` derlemesini kendi minik yardımcı scriptimle yapacağım (proje klasörüne dokunmadan, `/tmp/opencode` altında). Önce `.po` dosyasının yapısında `msgctxt`/çoğul var mı bakayım:

Şimdi demo scriptini yazıp çalıştırayım — `.po`'yu parse edip `.mo`'yu `/tmp/opencode` altına derleyecek, sonra `path` parametresiyle aktive edip örnekler çalıştıracak:

Derleme çalıştı ama `.mo` başlığındaki charset bilgisi bozulmuş görünüyor. Ayrıştırıcıyı debug edeyim:

Doğrulandı: `unicode_escape` UTF-8'i bozuyor ('sÄ±fÄ±r'). Ayrıştırıcıyı `ast.literal_eval` kullanacak şekilde düzeltip debug edeyim:

Teorileştirmeyi bırakıp doğrudan debug çıktısına bakayım:

Debug scriptimde de kaydırma hatası var; düzgün yazıp kötü anahtarı bulayım:

İki ayrı hata görüyorum (çift bozulma + kayma). Parser'ı düzeltip doğrudan debug edeyim:

Boş string `"\"` sarmalama çakışması — küçük düzeltme:

`unq`'ya tırnaklama gelmiş — regex tırnakları da yakalıyor. İki durumu da kabullenecek şekilde düzelteyim:

Kayıtlar artık doğru (90 kayıt, başlık + boş msgstr'ler net). `demo.py`'yi eski bozuk derleyiciyi atlayacak şekilde sadeleştireyim ve çalıştırayım:

Hata aynı ama artık `.mo` temiz — demek ki tablo ofsetlerimde kayma var. Yeni `.mo`'yu doğrudan inceleyip gettext ile yüklemeyi deneyeyim:

İlk 3 kayıt hâlâ eski bozuk düzende — dosya gerçekten güncellenmemiş olabilir. Dosya boyutu ve zaman damgasını kontrol edeyim:

Dosya güncel demek ki sorunu hâlâ yazım mantığında bir yerde. Kararlı bir adım: yazmadan önceki `sorted` çiftlerini bizzat yazdırayım:

Parse ve sıralama tamamen doğru! O zaman sorun `fix.py`'nin yazma bölümünde olmalı. Dosyanın o kısmını okuyayım:

Kod doğru görünüyor ama dosya farklı. Kesin kanıt için: aynı kodla üretilen beklenen baytları diske yazılanla karşılaştırayım ve bellek içi `.mo`'yu gettext ile yükleyeyim:

Çarpıcı: dosya bayt bayt aynı ve gettext yine de hatalı okuyor. Demek ki `.mo` formatının tablo düzenini yanlış biliyorum. CPython'un `gettext.py` kaynak koduna bakalım:

Düzen aynı görünüyor. O halde sorun başka yerde — `_parse`'ın devamını okuyayım:

Döngünün sonunu görmem lazım — `masteridx`/`transidx` nasıl ilerliyor:

`charset` satırı döngü içinde ve hata çoğul bir kayıtta oluşuyor — gettext bir **çeviri** metnini **msgid** gibi okuyor demek. Döngüyü birebir kopyalayıp hangi kayıtta ve neden olduğunu izleyeyim:

**Buldum!** `.mo` formatında iki tablo **arka arkaya** yazılmalı: önce tüm orijinal kayıt girdileri, sonra tüm çeviri girdileri. Ben her kaydın (orijinal, çeviri) çiftini **iç içe** yazmışım — CPython bu yüzden 45. çiftten itibaren tabloları kaydırarak okuyor ve çeviri metnini msgid sanıyor. Düzeltiyorum:

Çalıştı — Türkçe çıktı geldi. Küçük bir detayı doğrulayayım: `naturalsize` birimsiz çıktı çünkü `.po`'da birim dizileri (`MB` vb.) bilinçli olarak boş bırakılmış ve gettext boş çeviriyi olduğu gibi döndürüyor. Bunu testlerle karşılayayım:

Testler de aynı davranışı doğruluyor. Geçici demo dosyalarını temizleyeyim:

Proje değişmedi (`git status` temiz), geçici dosyalar silindi. İşte tam cevap:

# Türkçe çıktı alma ve yerelleştirmenin çalışma biçimi

## Kısa cevap

Evet, **Türkçe çevirisi var**: `src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` (Emre Çintay 2017, Furkan Kalkan 2023 tarafından çevrilmiş; 90 kayıdın ~45'i çevrilmiş durumda). Kullanım tek satır:

```python
import datetime as dt
import humanize

_t = humanize.i18n.activate("tr_TR")   # ya da humanize.activate("tr_TR")
humanize.naturaltime(dt.timedelta(seconds=3))   # '3 saniye önce'
humanize.i18n.deactivate()                       # İngilizce'ye dön
```

## Bu repoda kritik bir adım var: `.mo` derleme

Depoda **yalnızca `.po` kaynak dosyaları var, derlenmiş `.mo` yok**. `activate()` içindeki `gettext.translation(...)` ikili `.mo` ister; bulamazsa `FileNotFoundError` fırlatır. Bunu testler de doğruluyor — `tests/test_i18n.py:105` şunu yazıyor: *"Generate .mo with tox -e compile-translations"*.

Çözümler:

- **Geliştirme ortamında:** `tox -e compile-translations` (içinde `pybabel compile --directory src/humanize/locale --domain humanize` çalışıyor; `babel` paketi ister) veya doğrudan `msgfmt -o src/humanize/locale/tr_TR/LC_MESSAGES/humanize.mo src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po`
- **Son kullanıcısıysanız:** `pip install humanize` ile kurulan paketin tekerleklerinde `.mo`'lar derli gelir (`pyproject.toml`'da `build.artifacts = ["*.mo"]`) — hiçbir şey yapmanız gerekmez.

Bu ortamda `babel`/`msgfmt` kurulu değildi ve kurulamazdık; o yüzden demo için `.po → .mo`'yu kendi minik derleyicimle `/tmp` altında derledim (projeye dokunmadan, iş bitince sildim).

## Yerelleştirme nasıl çalışıyor?

1. **gettext tabanlı, dosya başına dil:** `i18n.py`, `humanize` domain'i için `gettext.translation("humanize", path, [locale])` çağırır ve `<yol>/<locale>/LC_MESSAGES/humanize.mo` dosyasını yükler. Yol vermezseniz paketin kendi `locale/` klasörüne bakar.
2. **Kod tarafı işaretleme:** Mesajlar `_gettext_noop` / `_ngettext_noop` / `_pgettext_noop` ile işaretlenip modül yükleme anında tanım olarak tutulur, çıktı anında `_gettext`/`_ngettext` ile çevrilir.
3. **Thread-bazlı aktivasyon:** `_CURRENT = threading.local()` — `activate()` yalnızca çağıran thread'i etkiler; çok thread'li uygulamada her thread kendi dilinde olabilir.
4. **İngilizce kısayolu:** `locale.startswith("en")` ise çeviri hiç aranmaz, doğrudan orijinal metin döner (i18n.py:78).
5. **Sayı ayraçları `.po`'dan gelmez:** `tr_TR`, `_THOUSANDS_SEPARATOR` / `_DECIMAL_SEPARATOR` sözlüklerine **kod içinde gömülmüş** (i18n.py:29,40: binlik `.`, ondalık `,`). Bu yüzden `intcomma(1_234_567.89)` → `'1.234.567,89'` çeviri dosyası olmadan da çalışır.

## Canlı doğrulama (bu ortamda derlenip çalıştırıldı)

```
--- Türkçe: activate('tr_TR') ---
naturaldelta(1001 sn) : 17 dakika
naturaltime(3 sn)     : 3 saniye önce
precisedelta(...)     : 2 gün, 1 saat ve 33.12 saniye
apnumber(4)           : dört
intcomma(1234567.89)  : 1.234.567,89
intword(1200000)      : 1,2 milyon
ordinal(1)            : 1.
```

Bunlar `tests/test_i18n.py`'nin beklediği değerlerle birebir örtüşüyor (`"3 saniye önce"`, `"3 gün sonra"`, `"1,2 milyon"` gibi).

## Bilmekte fayda var: iki pürüz

- **Dosya boyutu birimleri çevrilmemiş:** `.po`'da `kB`, `MB`, `GB`… dizilerinin `msgstr`'leri **boş**. gettext boş çeviriyi *gerçek çeviri* sayıp boş döndürür, bu yüzden Türkçe modda `naturalsize(1_000_000)` çıktısı `'1.0'` oldu — birim kayboluyor (İngilizce'de `'1.0 MB'`). `.po`'ya `msgstr "MB"` (kopya) eklenirse düzelir; testlerde bu kombinasyon için beklenen değer de yok.
- **Çevrilmemiş her şey İngilizce kalır:** Anahtar bulunamazsa gettext orijinal `msgid`'i döndürür.

Kısacası: Türkçe destek hazır ve sağlam; geliştirme ortamında tek yapmanız gereken `.mo`'yu bir kez derlemek (`tox -e compile-translations`), sonrasında `humanize.i18n.activate("tr_TR")` yeterli.