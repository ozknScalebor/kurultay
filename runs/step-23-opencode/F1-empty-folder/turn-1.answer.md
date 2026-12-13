İki dosya oluşturdum, 10 test geçiyor:

- `ortalama.py` — komut satırından sayıları alıp ortalamayı yazıyor; boş veya geçersiz girdide hata mesajıyla 1 çıkış kodu döndürüyor. Kullanım: `python ortalama.py 1 2 3 4` → `2.5`
- `test_ortalama.py` — unittest ile `ortalama`, `ayristir` ve `main` işlevlerini kapsıyor. Çalıştırma: `python -m unittest`