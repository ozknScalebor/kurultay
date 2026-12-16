Klasöre `ortalama.py` aracını ve `test_ortalama.py` testini yazacağım, sonra testleri çalıştırıp doğrulayacağım.

İki dosya yazıldı, Python 3.12.10 mevcut. Şimdi testleri ve aracı elle çalıştırıp doğruluyorum.

8 testin hepsi geçti. Son olarak aracın komut satırı davranışını doğruluyorum:

Argümansız çağrı beklendiği gibi hata kodu 1 döndürdüğü için `&&` zinciri durdu; geçersiz sayı durumunu ayrı çalıştırıyorum:

Tamamlandı. Klasörde iki dosya oluşturdum:

**`ortalama.py`** — Komut satırından verilen sayıların ortalamasını yazan araç:
- `python ortalama.py 1 2 3 4` → `2.5` yazdırır
- Argüman verilmezse kullanım metnini yazar, çıkış kodu 1
- Sayı olmayan argümanda `Hata: tüm argümanlar sayı olmalı` yazar, çıkış kodu 1
- Programatik kullanım için `ortalama(sayilar)` fonksiyonu ve `main(argv)` ayırılmış durumda

**`test_ortalama.py`** — Standart kütüphanedeki `unittest` ile 8 test: pozitif/ondalıklı/negatif/tek sayı hesabı, boş listede `ValueError`, ve `main` için geçerli argüman, argümansız, geçersiz sayı durumları (çıktı ve çıkış kodları dahil).

Doğrulama: `python -m unittest -v` → **8/8 test geçti**. Aracı elle de çalıştırdım: `1 2 3 4` → `2.5`, argümansız → kullanım metni, `5 xyz` → hata mesajı (Türkçe karakterler konsolda düzgün görünüyor).

Ekstra bir bağımlılık kurulmadı; testler yalnızca standart kütüphaneyi kullanıyor.