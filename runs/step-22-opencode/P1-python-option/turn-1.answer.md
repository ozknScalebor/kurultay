Şimdi `number.py` içindeki `intword` fonksiyonuna `short` parametresini ekliyorum:

Şimdi testleri ekliyorum:

pytest kurulamıyor (internet yok). Doctest (stdlib) ve manuel doğrulama ile kontrol edeyim:

`_version.py` gitignored olduğu için güvenle geçici stub oluşturdum. Şimdi doğrulama:

Doctest geçti (60 örnek, 0 hata). Betiğimde argüman sarmalama hatası var, düzeltiyorum:

Tüm 75 doğrulama senaryosu geçti. Geçici stub'ı temizleyip son kontrolü yapıyorum:

Tamamlandı. `intword` artık `short=True` ile `1.2M`, `3.4B` biçiminde kısa çıktı veriyor; varsayılan davranış aynı kaldı.

Değişiklikler:

**src/humanize/number.py**
- `human_powers`'a paralel `short_human_powers` sonek listesi eklendi: `K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc, Go` (src/humanize/number.py:223)
- `intword(value, format="%.1f", short=False)` imzası; `short=True` iken sayı ile sonek arasına boşluk konmuyor (src/humanize/number.py:325)
- Docstring'e örnekler ve `short` açıklaması eklendi

**tests/test_number.py**
- `test_intword_powers` genişletildi (üç listenin uzunlukları eşleşiyor)
- `test_intword_short`: tam yuvarlama taşması (`10**24 - 1` → `1.0Sp`), negatifler, `None`/NaN/inf, `format` kombinasyonları dahil ~40 durum
- `test_intword_short_rounding_rollover` ve `test_intword_short_googol_gap`

Doğrulama: pytest kurulamadı (ağ erişimi yok), bu yüzden stdlib doctest ile docstring örneklerini (60 örnek, 0 hata — `--doctest-modules` ile birebir aynı) ve tüm test durumlarını replike eden bir betikle (75 durum, tamamı geçti) kontrol ettim.