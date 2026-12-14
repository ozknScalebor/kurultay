Now let me check the project config to see how tests/doctests run:

Let me check how lint/typecheck/tests are run in this repo:

Now I have the full picture. Let me plan and implement:

Removing the comments per code style rules (docstring documents the mapping):

Now the function body:

Now add the tests after `test_intword_rounding_rollover` in tests/test_number.py:

Let me verify the final state of the changed code:

Now run the tests:

pytest/humanize aren't installed and I can't install anything. Let me check whether the package can be exercised directly from `src` with stdlib only:

The package needs a generated `_version.py` (hatch-vcs) and pytest isn't installed. I can't install anything, so I'll verify logic with a stdlib-only script in the temp dir (removed afterwards) that loads the module, runs the full existing default-behavior test matrix, my new short cases, and the doctests:

All cases and 61 doctests pass. Now clean up the helper script and check if ruff/mypy are available:

Tamamlandı.

**Değişiklikler**
- `src/humanize/number.py:223` — `human_powers` ile eş açıklı `short_powers` tuple'ı eklendi (K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc, Gg).
- `src/humanize/number.py:239` — `intword` imzasına `short: bool = False` eklendi; `short=True` iken birim sözcüğü yerine kısa ek kullanılıyor (`1.2M`, `3.4B`), sayı kısmı ve ondalık ayırıcı davranışı aynı. Varsayılan yol birebir korundu; docstring'e kısa biçim örnekleri ve açıklama girdi.
- `tests/test_number.py:192` — `test_intword_short`: 40 durum parametrik test (birimlerin tamamı, negatifler, taşma (rollover) uçları, `format` birlikteliği, NaN/Inf/None).

**Doğrulama**
- pytest, ruff ve mypy bu bilgisayarda kurulu değildi; kurulum yapmadım. Bunun yerine stdlib ile geçici bir betikle (sonra sildim) mevcut varsayılan-davranış matrisinin tamamını, yeni kısa biçim durumlarını ve 61 doctest'i koştum — hepsi geçti. `pytest`/`mypy`/`ruff` kurulu bir ortamda `tox -e py` ile de teyit edilebilir.

Not: Googol için standart bir kısaltma yok; kısa biçimde `Gg` seçtim (docstring'de belgeli).