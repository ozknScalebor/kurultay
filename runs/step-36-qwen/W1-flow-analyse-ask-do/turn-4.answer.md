Önce mevcut durumu doğrulayayım: hafızama göre `intword(short=True)` daha önce konuşulmuştu — kodda var mı, varsa hangi deseni izlemişiz, ona bakıyorum.

Hafızadaki `intword(short=True)` kararı bu ağaçta yok (grep boş döndü; çalışma ağacı temizdi) — o yüzden deseni hafızadaki karardan alıyorum: `short: bool` parametresi, çevrilmeyen ekler, çoğul yok. Şimdi test dosyasının stilini okuyorum.

Hafızadaki `intword(short=True)` kararı bu ağaçta yok (grep boş döndü; o oturumun işi commitlememiş ya da geri alınmış) — o yüzden deseni hafızadaki karardan alıyorum: `short: bool` parametresi, çevrilmeyen ekler, çoğul yok. Planım:

- `naturaldelta`'ya `short: bool = False` eklemek (imza sonunda — `naturaltime`'ın konumsal çağrısı bozulmaz)
- Ek seti: `µs, ms, s, m, h, d, mo, y` (ay = `mo`, dakika ile karışmasın); `"a moment" → "0s"`; yıllarda binlik ayraç yok
- Varsayılan yol birebir aynı kalır; `tests/test_time.py`'ya parametrize testler

Şimdi `src/humanize/time.py` düzenlemelerini yapıyorum:

İmza ve docstring tamam. Şimdi gövdedeki dönüş noktalarına kısa biçim ekliyorum:

Alt-saat ve saniye yolları tamam. Şimdi gün/ay/yıl dalları:

Kaynak kodu tamam. Şimdi `tests/test_time.py`'ya testleri ekliyorum (mevcut parametrize stiliyle, `test_naturaldelta_too_large_value_raises` sonrasına):

Testler eklendi. Şimdi doğrulama: pytest yok (hafızamdaki kural), bu yüzden standart kütüphane ile geçici bir doğrulama betiği yazıyorum — hem **varsayılan davranışın birebir korunduğunu** (mevcut test dosyasındaki tüm parametrize durumları) hem de **yeni kısa biçimleri** kontrol edecek:

237 kontrolün tamamı geçti. Geçici betiği ve derleme artıklarını temizliyorum, ayrıca `git status` ile yalnızca beklenen iki dosyanın değiştiğini teyit ediyorum:

Yalnızca `src/humanize/time.py` ve `tests/test_time.py` değişmiş — 152 ekleme, 0 silme (varsayılan yola dokunulmadığının kanıtı). Şimdi hafızayı güncelliyorum: yeni `short` şemasını kaydedip, ağaçta bulunmayan `intword(short)` hafızasını düzeltiyorum.

Yeni hafıza kaydı indekslenmiş. Şimdi `intword` hafızasını düzeltiyorum — bu oturumda grep ile doğruladım ki `intword(short=True)` kodu çalışma ağacında yok (önceki oturumun kararı koda girmemiş):

Tamamlandı. Özet:

## Yapılan değişiklikler (2 dosya, +152 satır, 0 silme)

**`src/humanize/time.py`** — `naturaldelta`'ya `short: bool = False` eklendi (imzanın sonunda, böylece `naturaltime`'ın konumsal çağrısı `naturaldelta(delta, months, minimum_unit)` bozulmaz):

```pycon
>>> naturaldelta(dt.timedelta(hours=3))
'3 hours'
>>> naturaldelta(dt.timedelta(hours=3), short=True)
'3h'
```

Ek şeması (çevrilmez, çoğulsuz, boşluksuz): `µs ms s m h d mo y` — ay için `mo` (dakika `m` ile karışmasın). `"a moment" → "0s"`; iki bileşenli yıllar `"1y 4mo"`, `"1y 135d"`; yıllarda binlik ayraç yok (`"1141y"`, uzun biçim `"1,141 years"`). Birim seçimi/yuvarlama mantığı kısa biçimde de birebir aynı çalışır; docstring'e parametre açıklaması ve doctest örneği eklendi.

**`tests/test_time.py`** — mevcut stile uygun 4 test: `test_naturaldelta_short` (41 durum + negatif değer kontrolleri), `test_naturaldelta_short_nomonths`, `test_naturaldelta_short_minimum_unit` (ms/µs ekleri), `test_naturaldelta_short_non_finite` (nan/inf `short=True` ile de değişmeden döner).

## Doğrulama

- `py_compile`: iki dosya da sorunsuz derlendi.
- Geçici (artık silinmiş) stdlib betiğiyle **237 kontrol geçti**: mevcut test dosyasındaki tüm varsayılan davranış durumları (uzun biçim, `minimum_unit`, `months=False`, nan/inf, `OverflowError` sözleşmesi) değişmediğini teyit etti + tüm yeni kısa biçim durumları doğru.
- `git diff --stat`: yalnızca beklenen iki dosya, saf ekleme.

**Dürüstçe not:** pytest bu makinede kurulu olmadığından gerçek `pytest` koşusu yapılamadı — betiğim mevcut parametrize durumlarının birebir kopyasını çalıştırdığı için CI'daki `pytest tests/test_time.py` koşusunun da geçmesi beklenir.

İki takip önerisi (istemezseniz dokunmadım): `naturaltime`'a da `short` açmak ve README kullanım bölümüne kısa biçim örneği eklemek.