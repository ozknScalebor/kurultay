Küçük bir Python aracı (`ortalama.py`) ve unittest tabanlı testini (`test_ortalama.py`) yazıp testleri çalıştıracağım.

Dosyalar yazıldı, Python 3.12 mevcut. Şimdi testleri çalıştırıyorum.

9 test de geçti. Araçın komut satırında da çalıştığını hızlıca doğrulayıp, test sırasında oluşan `__pycache__` klasörünü temizliyorum.

Tamamlandı. İki dosya oluşturuldu ve doğrulandı:

**`ortalama.py`** — Komut satırından verilen sayıların ortalamasını yazan araç:
- `python ortalama.py 3 5 10` → `6.0` (komut satırında doğrulandı)
- Geçersiz girdide (`abc` gibi) hatayı bildirip 1, argüman verilmezse kullanım mesajıyla 2 çıkış kodu döner.

**`test_ortalama.py`** — Standart kütüphanedeki `unittest` ile yazılmış test; 9 testin tamamı geçti (`python -m unittest -v`):
- `ortalama()`: pozitif, ondalıklı, tek sayı, negatif ve boş liste hata durumu
- `main()`: çıktı yazdırma, ondalıklı girdi, argüman yok ve geçersiz girdi senaryoları (çıkış kodları + mesajlar dahil)

Test çalıştırırken oluşan `__pycache__` klasörü silindi; klasörde yalnızca istenen iki dosya var.