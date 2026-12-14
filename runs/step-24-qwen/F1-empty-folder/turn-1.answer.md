Bu klasör boş görünüyor. Küçük bir komut satırı aracı (`ortalama.py`) ve onun birim testlerini (`test_ortalama.py`, yalnızca standart kütüphane ile) yazıp sonra çalıştırarak doğrulayacağım.

Dosyalar yazıldı. Şimdi testleri ve aracın davranışını çalıştırarak doğrulayacağım.

Tamamlandı, tüm doğrulamalar geçti.

**Oluşturulan dosyalar** (yalnızca standart kütüphane, ek bağımlılık yok):

- `ortalama.py` — komut satırından verilen sayıların ortalamasını hesaplayıp yazdırır:
  - `python ortalama.py 1 2 3` → `2.0`
  - Sayılar yerine argüman verilmezse kullanım mesajı yazar, çıkış kodu 2
  - Geçersiz girdide (`python ortalama.py 5 abc`) hataya neden olan girdiyi belirterek hata mesajı yazar, çıkış kodu 1
- `test_ortalama.py` — `unittest` ile 8 test: tamsayı/ondalık/negatif/tek sayı ortalamaları, boş liste hatası, çıktı biçimi, kullanım mesajı ve geçersiz girdi davranışı (çıkış kodları dahil)

**Doğrulama sonuçları:**

- `python -m unittest -v` → **8 test, tamamı geçti** (0.006 sn)
- `python ortalama.py 1 2 3` → `2.0` (çıkış kodu 0)
- `python ortalama.py` → `Kullanım: python ortalama.py <sayı> [<sayı> ...]` (çıkış kodu 2)
- `python ortalama.py 5 abc` → `Hata: 'abc' bir sayı değil` (çıkış kodu 1)

Testleri çalıştırmak için: `python -m unittest -v` (istediğinizde `pytest` ile de uyumlu çalışır).