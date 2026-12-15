Now I'll implement the `short` parameter in `intword`:

Now the tests, added after `test_intword_rounding_rollover`:

pytest isn't installed on this machine (and I'm not allowed to install packages). I'll verify the logic directly by importing the module from `src`:

`_version.py` is a gitignored build artifact from hatch-vcs. I'll create a minimal stub, run the checks, and delete it afterwards:

The stub was never created because the earlier command failed to parse. Creating it now:

All checks pass. Cleaning up the helper files:

Tamamdır. Yapılan değişiklikler:

**`src/humanize/number.py`**
- `human_powers` ile aynı sırada `short_human_powers` demeti eklendi (`K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc, Go`) — src/humanize/number.py:223
- `intword` fonksiyonuna `short: bool = False` parametresi eklendi; `short=True` olduğunda `"1.2M"` biçiminde, birimsiz ve çevrilmeden döner; ondalık ayırıcı (locale) davranışı uzun biçimle aynı kalır — src/humanize/number.py:239
- Docstring'e `short` açıklaması ve doctest örnekleri eklendi

**`tests/test_number.py`**
- `test_intword_short_powers` (uzunluk eşleşmesi), `test_intword_short` (taşan birimler, negatifler, NaN/Inf/None dahil ~35 durum), `test_intword_short_format` (format etkileşimi) ve `test_intword_short_rounding_rollover` (yuvarlama ile sonraki birime geçiş) eklendi

Doğrulama: Bu makinede pytest/ruff/mypy kurulu değil (kurulum yapamıyorum), o yüzden modülü doğrudan `src`'ten içe aktarıp tüm beklenen çıktıları (varsayılan davranış dahil) elle kontrol ettim — hepsi geçti. Doctest örnekleri de bu çıktılarla birebir aynı; `pytest` çalıştırıldığında CI'da doğrulanır.

Not: Geçici doğrulama scriptini ve sahte `_version.py` dosyasını sildim; projede yalnızca istenen iki dosya değişmiş durumda.