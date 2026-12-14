Önce klasörün içeriğine ve Python kurulumuna bakayım, sonra plana göre aracı ve testini yazacağım.

Klasör boş ve Python 3.12.10 kurulu. Planım:

1. **`ortalama.py`** — Komut satırı argümanlarından sayıları alıp ortalamasını yazan küçük araç: `ortalama()` fonksiyonu (hesaplama), `sayiya_cevir()` (dönüştürme/hata denetimi) ve `main()` (CLI, hata durumlarında uygun mesaj + çıkış kodu).
2. **`test_ortalama.py`** — Yalnızca standart kütüphanedeki `unittest` ile birim testleri (pozitif/ondalıklı/negatif sayılar, boş liste, geçersiz girdi, CLI çıktısı).
3. Testleri çalıştırıp aracı örnek girdiyle doğrulamak.

Dosyalar oluşturuldu. Şimdi testleri çalıştırıp aracı örnek girdiyle doğrulayayım:

Tüm 13 test geçti ve araç beklendiği gibi çalışıyor. Son bir kontrol olarak dosyaların tam ve doğru kaydedildiğini doğrulayayım:

Tamamlandı. İki dosya oluşturdum, 13 testin tamamı geçti ve araç komut satırında doğrulandı.

## Oluşturulan Dosyalar

**`D:\a\_temp\run-work\empty-1797219278535\boş proje\ortalama.py`** — Küçük CLI aracı:
- `ortalama(sayilar)`: Sayı listesinin aritmetik ortalamasını döndürür; boş listede `ValueError` yükseltir.
- `sayiya_cevir(metinler)`: Metinleri `float`'a çevirir; geçersiz değerde açıklayıcı `ValueError` yükseltir.
- `main(argv)`: Komut satırı arayüzü — argüman yoksa kullanım mesajı, geçersiz sayıda hata mesajı yazar (ikisi de `stderr`'e, çıkış kodu 1); başarıda `Ortalama: <değer>` yazıp 0 döndürür.

**`D:\a\_temp\run-work\empty-1797219278535\boş proje\test_ortalama.py`** — Yalnızca standart kütüphane (`unittest`) kullanan birim testler:
- Hesaplama testleri: pozitif, tek, ondalıklı, negatif sayılar, sıfır ortalaması, boş liste hatası
- Dönüştürme testleri: tam/ondalıklı/negatif sayılar, geçersiz değer hatası
- CLI testleri: doğru çıktı, argsız kullanım mesajı, geçersiz sayı hata mesajı ve çıkış kodları

## Doğrulama Sonuçları

```
python -m unittest -v   →  Ran 13 tests ... OK
python ortalama.py 1 2 3 4    →  Ortalama: 2.5
python ortalama.py 10 20 30   →  Ortalama: 20.0
python ortalama.py            →  (stderr) Kullanım: python ortalama.py <sayı1> <sayı2> ... ; çıkış kodu 1
python ortalama.py 5 x        →  (stderr) Hata: Geçersiz sayı: 'x' ; çıkış kodu 1
```

Not: Dosyalar UTF-8 olarak yazıldı; Türkçe karakterler (ı, ç, ş, ö, ü) dosya içinde sorunsuz. Yukarıdaki komut çıktısında stderr'de görünen bozuk karakterler yalnızca terminal yakalama/kod sayfası görüntüsüdür — dosya içeriğinde bir sorun yok. Testleri `python -m unittest -v` komutuyla (veya `python test_ortalama.py`) istediğiniz zaman çalıştırabilirsiniz.