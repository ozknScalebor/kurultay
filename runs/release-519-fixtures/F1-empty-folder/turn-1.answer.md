Klasör boş, pytest kurulu değil; testi stdlib `unittest` ile yazacağım.

İki dosya oluşturdum, 8 test de geçti:

- `ortalama.py` — komut satırındaki sayıların ortalamasını yazar; sayı yoksa ya da geçersizse `Hata:` mesajıyla 1 çıkış koduyla döner.
- `test_ortalama.py` — `unittest` tabanlı test (pytest kurulu olmadığı için stdlib'i kullandım).

Kullanım: `python3 ortalama.py 1 2 3` → `2.0`, çalıştırma testleri: `python3 -m unittest`