Klasöre bakıp Python'un durumunu kontrol edeyim.

Klasör boş, Python 3.12 var. Aracı ve testini yazıyorum:

İki dosya da oluştu. Şimdi testleri ve aracı çalıştırarak doğrulayayım:

Hazır. İki dosya oluşturdum ve hepsi sorunsuz çalışıyor:

## Oluşturulan dosyalar

### `ortalama.py` — Araç
Komut satırından verilen sayıların ortalamasını hesaplar:

- **`ortalama(sayilar)`** — listenin aritmetik ortalamasını döndürür; boş listede `ValueError` yükseltir.
- **`sayilari_ayristir(degerler)`** — metin değerleri sayıya çevirir; anlaşılmayan değeri hata mesajında gösterir.
- **`bicimlendir(deger)`** — sonuç tam sayıysa kusuratsız yazar (`3.0` → `3`).
- **`main()`** — hata durumunda anlamlı çıkış kodları döndürür: `2` argüman yok, `1` geçersiz sayı, `0` başarı.

Kullanım örnekleri (doğrulandı):
```
python ortalama.py 3 5 8   →  5.333333333333333
python ortalama.py 2 4     →  3
python ortalama.py 3 abc   →  Hata: 2. değer sayı değil: 'abc'
python ortalama.py         →  Kullanım: python ortalama.py <sayı1> <sayı2> ...
```

### `test_ortalama.py` — Testler
Yalnızca standart kütüphane kullanan `unittest` tabanlı **11 test**; çekirdek fonksiyonu, sayı ayrıştırmayı ve `main()`'in çıktı ile çıkış kodlarını (stdout/stderr yönlendirmesiyle) kapsıyor:

```
python -m unittest -v
...
Ran 11 tests in 0.001s — OK
```

Not: Komut satırında ondalıklı sayılar için nokta kullanın (örn. `1.5`); Python'un `float` ayrıştırıcısı virgüllü yazımı kabul etmez.