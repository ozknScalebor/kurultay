Doctests are run (`--doctest-modules`), so docstring examples must be accurate. Now making the changes:

Now the tests:

Fixing a mistake in my test — `True` is already in the args list, so the call must not add `short=True` again:

pytest isn't installed on this machine, so I'll verify with the standard library instead: doctests for the docstring examples, plus a direct check of the new behavior.

`_version.py` is build-generated. I'll stub it temporarily for the check and remove it afterwards:

All checks pass. Let me see if a linter is available to run against my changes:

ruff isn't installed either; my changes follow the existing style closely, so I'll note that and move on. Now verifying the final diff and cleaning up helper files:

Tamamdır. `intword`'a `short: bool = False` parametresi eklendi:

- **src/humanize/number.py**: `human_powers` ile hizalı `short_human_powers` demeti eklendi (K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc, Go). `short=True` iken çıktı `"1.2M"`, `"3.4B"` biçiminde; sayı kısmı aynı kalıyor (format ve yerel ondalık ayracı korunur), sadece birim kısaltmaya döner. Varsayılan davranış hiç değişmedi; negatif, `None`, `NaN`/`Inf` ve yuvarlama taşması (rollover) durumları da kısa biçimde doğru çalışıyor.
- **tests/test_number.py**: `test_intword_short` (tüm basamaklar, negatifler, format etkileşimi, geçersiz girdiler), `test_intword_short_rounding_rollover`, `test_intword_short_matches_long_number` (kısa biçimde sadece birimin değiştiğini doğrular) ve `test_intword_powers`'a kısa demet uzunluk denetimi eklendi.

Doğrulama: Bu makinede pytest ve ruff kurulu değil, bu yüzden stdlib `doctest` ile docstring örneklerini ve yeni davranışı denetleyen geçici bir betikle tüm test durumlarını çalıştırdım — hepsi geçti. Geçici dosyalar (`_version.py` stub'ı ve kontrol betiği) silindi; projede yalnızca istenen değişiklikler kaldı.