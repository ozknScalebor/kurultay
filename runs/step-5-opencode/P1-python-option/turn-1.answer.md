Now I'll implement the change in `src/humanize/number.py`:

Now the tests — I'll add parametrized cases to the existing `test_intword` plus a dedicated short-mode test:

pytest isn't available offline, so I'll verify with stdlib `doctest` plus a manual check of the test matrix:

All checks pass. Let me verify formatting/lint if ruff is available:

Tamamlandı. Değişiklikler:

**`src/humanize/number.py`**
- `short_suffixes` adlı yeni bir demet eklendi (`K`, `M`, `B`, `T`, `Qa`, `Qi`, `Sx`, `Sp`, `Oc`, `No`, `Dc`, `Go`) — src/humanize/number.py:222
- `intword` artık `short: bool = False` parametresi alıyor; `short=True` iken birim yerine kısa sonek kullanılıyor (boşluksuz: `1.2M`, `3.4B`) — src/humanize/number.py:249. Kısa biçim çevrilmez (semboldür), format/ondalık ayırıcı ve yuvarlama taşma (carry) mantığı aynı şekilde çalışır.
- `short=False` (varsayılan) davranışı birebir aynı kaldı; docstring'e kısa biçim örnekleri eklendi.

**`tests/test_number.py`**
- `test_intword` matrisinin tam karşılığı olan `test_intword_short` parametrize testi eklendi (test_number.py:150) — negatifler, taşma (`999500 → 1M`), `NaN`/`Inf`, `None`, googol dahil.

Doğrulama: pytest ortamda yok/pip'e ağ kapalı olduğundan stdlib `doctest` (0 hata) ve 42 kısa-biçim testi + rollover + varsayılan davranış kontrollerini içeren bir betikle test edildi; hepsi geçti.