Klasör boş görünüyor; komut satırı argümanlarının ortalamasını yazan bir Python aracı (`ortalama.py`) ve bunun birim testlerini (`test_ortalama.py`) yazıp çalıştıracağım.

İki dosya oluşturuldu. Şimdi testleri ve aracı çalıştırarak doğrulayacağım.

9 test de geçti. Şimdi aracı uçtan uca çalıştırıyorum.

Hazır. İki dosya oluşturuldu ve doğrulandı:

**`ortalama.py`** — Komut satırından verilen sayıların ortalamasını hesaplayıp yazan araç:
- `ortalama(sayilar)` fonksiyonu aritmetik ortalamayı döndürür; boş listede `ValueError` verir
- `argparse` ile en az bir sayı zorunlu; sayı olmayan girdilerde anlamlı hata iletisi çıkar
- `-h` ile kullanım yardımı da mevcut

**`test_ortalama.py`** — 9 birim test (stdlib `unittest`, ek bağımlılık yok): pozitif/ondalıklı/negatif sayılar, tek sayı, boş liste hatası, `main` çıktısı ve hatalı argüman senaryoları.

Doğrulama sonuçları:
- `python -m unittest test_ortalama -v` → **9 test OK**
- `python ortalama.py 1 2 3` → `2.0`
- `python ortalama.py 1.5 2.5 4` → `2.6666666666666665`
- `python ortalama.py -2 2 10` → `3.3333333333333335`