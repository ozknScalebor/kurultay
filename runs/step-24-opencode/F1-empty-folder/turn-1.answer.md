Klasör boş, Python 3.12.10 kurulu. Önce araç ve testi yazıyorum; test çalıştırıcısı olarak pytest var mı diye de bakacağım.

pytest yok; bu yüzden standart kütüphanedeki `unittest` ile bağımlılıksız test yazacağım.

Şimdi testleri çalıştırıp aracı da elle deniyorum.

Boş argüman testinde `argparse` doğrudan `SystemExit(2)` fırlattığı için test düzeltmesi gerekiyor:

Tamamdır. İki dosya oluşturdum:

- **`ortalama.py`** – komut satırından sayıları alıp ortalamayı yazan araç. Kullanım: `python ortalama.py 1 2 3` → `2.0`. Geçersiz girdi hata mesajı ve sıfırdan farklı çıkış koduyla raporlanıyor.
- **`test_ortalama.py`** – standart kütüphanedeki `unittest` ile yazılmış 10 test; `python -m unittest` ile çalıştırılıyor. Hepsi geçiyor.