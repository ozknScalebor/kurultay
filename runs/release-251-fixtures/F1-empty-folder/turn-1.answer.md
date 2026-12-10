Boş klasöre iki gerçek proje dosyası ekledim:

- **average.py**: Komut satırından verilen sayıların ortalamasını yazdıran küçük CLI aracı. `argparse` ile en az bir sayı zorunlu (`nargs="+"`, `type=float`), ortalamayı hesaplayan `average(numbers)` fonksiyonu ayrı ve boş girişte `ValueError` fırlatıyor. Çıktı sayının kendisi (örn. `python3 average.py 1 2 3 4` → `2.5`); argümansız veya sayı olmayan girişte argparse hata mesajıyla sıfırdan farklı çıkış kodu veriyor.
- **test_average.py**: Stdlib `un