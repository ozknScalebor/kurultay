Now I'll add the `short` parameter to `intword` in src/humanize/number.py:

Now the tests. Let me check the test file imports first:

pytest isn't installed and there's no network access, so I'll verify with stdlib `doctest` and a plain assertion script instead:

`_version.py` is a gitignored build artifact; I'll create it temporarily to run verification and delete it afterwards:

The code is right — my assertion was wrong (10³⁰−1 carries to decillion? no — to nonillion is 10²⁷... let me verify): 10³⁰−1 rounds to 1000.0 nonillion → carries to 1.0 decillion... but the test at line 176 shows exponent 30 → units[9]="nonillion". Let me fix the assertion:

Doctests pass and all assertions pass. Let me check ruff/mypy availability for lint, then clean up:

Tamamlandı. `intword` artık `short` parametresi alıyor (src/humanize/number.py:239); varsayılan davranış aynı kaldı.

- `short=True` iken birim yerine kompakt sonek kullanılır: `12.4K`, `1.2M`, `3.4B`, `1.2T`, `1.0Qa`, `3.5Sx`, `8.1Dc`, `2.0Googol`… Sonekler `short_powers` dizisinde (`human_powers` ile aynı sırada, number.py:223).
- Yuvarlama taşması (ör. 999999 → `1.0M`), negatif sayılar, `None`/NaN/Inf ve `format` parametresi kısa biçimde de çalışıyor; ondalık ayraç yerel ayara göre uygulanıyor.
- Testler: `test_intword_short` (27 durum) ve varsayılanın değişmediğini kontrol eden `test_intword_short_default_unchanged` (tests/test_number.py:151).
- Doctest örnekleri de eklendi.

Doğrulama hakkında not: Bilgisayarda pytest, ruff ve mypy yok, ağ erişimi de kapalı; bu yüzden pytest kurulumu yapmadım. Stdlib `doctest` ile doctest'leri geçti (0 hata) ve geçici bir betikle tüm kısa biçim iddialarını çalıştırarak doğruladım; betik ve geçici `_version.py` dosyası silindi. Kalan testleri çalıştırmak için `pip install -e .[tests]` sonrası `pytest` yeterli.