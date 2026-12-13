İki dosya oluşturuyorum: araç (`ortalama.py`) ve testi (`test_ortalama.py`).

Şimdi aracı hızlıca deneyip testleri çalıştırıyorum:

Hazır. İki dosya oluşturdum ve 10 testin tamamı geçti:

**`ortalama.py`** – araç
- `python ortalama.py 1 2 3 4` → `2.5` yazdırır
- Ondalıklı ve negatif sayıları kabul eder; argüman yoksa veya geçersiz girdi varsa hatayı `stderr`'e yazıp `2` çıkış koduyla kapanır
- Mantık `ortalama()` ve `sayilari_ayristir()` fonksiyonlarına bölünmüş durumda; `main()` çıkış kodu döndürdüğü için de test edilebilir

**`test_ortalama.py`** – testler (yalnızca standart kütüphane `unittest` ile)
- `ortalama()`: basit/ondalıklı/negatif/tek sayı ve boş liste hata durumu
- `sayilari_ayristir()`: geçerli ve geçersiz girdiler
- `main()`: çıktıyı doğru yazdırma, argümansız hata, geçersiz girdi hata (stdout/stderr yakalanarak)

Çalıştırmak için:
```
python ortalama.py 4 10 6.5
python -m unittest -v
```