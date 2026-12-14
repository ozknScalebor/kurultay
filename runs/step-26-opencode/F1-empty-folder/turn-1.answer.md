Klasör boş, Python 3.12.10 mevcut. Testleri ek bağımlılık gerektirmemesi için standart kütüphanedeki `unittest` ile yazacağım.

İki dosya oluşturdum, 7 test de geçiyor:

- **`ortalama.py`** — komut satırından verilen sayıların ortalamasını yazar (`python ortalama.py 1 2 3 4` → `2.5`). Girdi yoksa kullanım metnini, sayı olmayan girdi varsa hata mesajını yazıp `1` koduyla çıkar.
- **`test_ortalama.py`** — standart kütüphanedeki `unittest` ile yazıldı (ek kurulum gerekmez): pozitif/negatif/ondalıklı sayılar, boş ve geçersiz girdi durumlarını kapsar.

Çalıştırma:
```
python -m unittest
```