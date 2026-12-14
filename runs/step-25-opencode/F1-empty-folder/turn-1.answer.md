Klasör boş, Python 3.12.10 mevcut. Araç ve testi yazıyorum:

Şimdi doğrulayayım – araçla örnek hesap ve testleri çalıştırıyorum:

Hazır. İki dosya oluşturdum, ikisi de çalışıyor:

- **ortalama.py** – `python ortalama.py 1 2 3 4` → `2.5` yazar; sayıyı `ortalama(sayilar)` işleviyle hesaplar, boş girişte hata verir.
- **test_ortalama.py** – stdlib `unittest` ile 5 test (basit ortalama, tek sayı, negatifler, ondalıklılar, boş liste). `python -m unittest` ile çalıştırılır; 5/5 geçti.