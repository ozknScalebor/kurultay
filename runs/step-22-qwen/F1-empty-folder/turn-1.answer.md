Küçük bir ortalama aracı ve unittest tabanlı testini yazıp çalıştırarak doğrulayacağım.

Şimdi aracı ve testleri çalıştırıp doğrulayayım:

Tamamlandı. İki dosya oluşturdum, ikisi de doğrulandı:

- **`ortalama.py`** — `ortalama(sayilar)` fonksiyonu ortalamayı hesaplar (boş listede `ValueError`), `main()` komut satırı girdisini işler. Argümansız çağrıda kullanım mesajı, sayı olmayan girdide hata mesajı verir (çıkış kodu 2).
- **`test_ortalama.py`** — 7 unittest: temel ortalama, tek sayı, ondalıklı/negatif sayılar, boş liste hatası, komut satırı çıktısı ve iki hata durumu.

Doğrulama: `python ortalama.py 1 2 3 4` → `2.5`; `python -m unittest -v` → **7 test, tümü geçti**.

Kullanımı:
```
python ortalama.py 10 20 30   →  20.0
```