Boş klasöre komut satırından verilen sayıların ortalamasını yazan Python aracı ve testini ekledim:

- **average.py**: `average(numbers)` fonksiyonu (liste boşsa ValueError), `parse_numbers` ile float'a çevirme, `main(argv)` CLI girişi. Argüman yoksa veya sayıya çevrilemeyen argüman varsa hatayı stderr'e yazıp 1 ile çıkıyor; başarıda ortalamayı float olarak yazdırıyor (örn. `python3 average.py 1 2 3` → `2.0`).
- **test_average.py**: 9 unittest — fonksiyon (3 sayı, tek sayı, negatif/ondalık, boş l