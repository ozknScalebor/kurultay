Klasör boş, Python 3.12.10 var. Aracı ve testini yazıyorum:

Şimdi testleri ve aracın kendisini doğruluyorum:

Hazır. Klasörde iki dosya var:

- `ortalama.py` – komut satırından verilen sayıların ortalamasını yazar (`python ortalama.py 1 2 3 4` → `2.5`); geçersiz girdi veya boş argüman durumunda hata mesajı verip 1 koduyla çıkar.
- `test_ortalama.py` – 10 test (unittest); `python -m unittest` ile çalışır, hepsi geçiyor.