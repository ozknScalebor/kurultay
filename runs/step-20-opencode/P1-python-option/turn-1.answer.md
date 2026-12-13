Now I'll check how `intword` appears elsewhere (docs, README):

Now I'll make the change:

Now add the tests after `test_intword_rounding_rollover`:

Şimdi testleri çalıştırın (projede `--doctest-modules` etkin, yani docstring örnekleri de doğrulanıyor):

Pytest yok ve ağ erişimi kapalı. Doctests dahil elle doğrulayayım:

Tüm doğrulamalar geçti (60 doctest dahil). Geçici `_version.py` dosyasını temizleyeyim ve son durumu kontrol edeyim:

Tamamlandı. `intword` artık `short` parametresi alıyor; varsayılan davranış aynı kaldı.

**Değişiklikler:**

1. **src/humanize/number.py:224** – `intword(value, format="%.1f", short=False)`
   - `short=True` iken `human_powers` ile hizalı `short_human_powers` demeti kullanılır: K (thousand), M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc, Gg (googol)
   - Çıktı boşluksuz olur: `intword(1_200_000, short=True)` → `'1.2M'`, `intword(1_200_000_000, short=True)` → `'1.2B'`
   - Taşma (rollover) düzeltmesi kısa biçimde de geçerli: `10**24 - 1` → `'1.0Sp'`
   - Docstring'e 3 doctest örneği ve `short` açıklaması eklendi

2. **tests/test_number.py** – Üç yeni test:
   - `test_intword_short`: tüm ekler, negatifler, taşmalar, `None`/NaN/Inf
   - `test_intword_short_formats`: `format` etkileşimi (`%.0f`, `%.3f` vb.)
   - `test_intword_short_leaves_default_untouched`: `short=True` verilmeyince uzun biçim değişmediğini garanti eder

**Doğrulama:** Ortamda pytest yok ve ağ erişimi kapalı olduğu için `pip install` başarısız oldu. Bunun yerine `number.py`'nin 60 doctest'ini ve yeni testlerdeki tüm beklenen değerleri elle (doctest modülü + doğrudan fonksiyon çağrılarıyla) çalıştırdım — hepsi geçti. pytest kurulu bir ortamda `pytest tests/test_number.py` ile tekrar doğrulanabilir.