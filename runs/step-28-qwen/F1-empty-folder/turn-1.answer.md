Klasörde Python ile komut satırı ortalaması hesaplayan bir araç ve testini yazacağım, sonra testi çalıştırarak doğrulayacağım.

İki dosya oluşturdum. Şimdi testleri çalıştırıp aracı da bir örnekle deniyorum.

8 test de geçti. Aracın kendisini de komut satırından bir örnekle deniyorum:

Hazır. Klasörde iki dosya var:

**`ortalama.py`** — araç
- `python ortalama.py 1 2 3 4` → `2.5`
- Argüman yoksa kullanım mesajı yazıp `2`, sayı olmayan argüman varsa hata mesajı yazıp `1` çıkış kodu verir; ortalama `ortalama()` fonksiyonunda ayrıca test edilebilir durumda.

**`test_ortalama.py`** — testi (stdlib `unittest`, ek bağımlılık yok)
- Fonksiyon testleri: basit ortalama, tek sayı, ondalıklı, negatif sayılar, boş liste `ValueError` fırlatır.
- `main` testleri: stdout'a doğru sonucu yazması, geçersiz argümanda hata mesajı + çıkış kodu, argümansız kullanım mesajı.
- Çalıştırma: `python -m unittest test_ortalama -v` — **8/8 test geçti**.

Aracı da örnek girişlerle (`1 2 3 4` → `2.5`, `10 -5 1.5` → `2.166…`) komut satırından doğruladım.