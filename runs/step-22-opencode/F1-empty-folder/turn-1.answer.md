İki dosya oluşturdum, 9 test geçti:

- **`ortalama.py`** – araç: `python ortalama.py 1 2 3 4` → `2.5`; geçersiz girdide `Hata:` mesajıyla 1 dönüş kodu verir.
- **`test_ortalama.py`** – test: `python -m unittest discover` ile çalışır (pozitif/negatif/küsürlü sayılar, boş liste, hatalı girdi, CLI çıktısı).