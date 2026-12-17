Boş klasör. İki dosya oluşturup testleri çalıştıracağım: `ortalama.py` (araç) ve `test_ortalama.py` (unittest ile, ek paket gerekmeden).

Hazır, 8 test de geçiyor:

- **ortalama.py** – `python3 ortalama.py 4 8 6` → `6.0`; argüman yoksa kullanımı, sayı olmayan argümanda hata mesajı yazıp 2 çıkış koduyla döner
- **test_ortalama.py** – stdlib `unittest` ile; `python3 -m unittest` komutla çalışır, ek paket kurulması gerekmez