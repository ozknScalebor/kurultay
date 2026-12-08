Boş olan klasöre komut satırından verilen sayıların ortalamasını yazan Python aracı ve testi eklendi.

**Yazılan dosyalar (teslim edilen gerçek proje dosyaları):**
- `average.py`: `python average.py 1 2 3.5` şeklinde çalışır; argparse ile sayıları alır (nargs="+", float), `average(values)` fonksiyonu `sum/len` ile ortalamayı hesaplar, boş girdi `ValueError` verir. Sayı verilmediğinde argparse 2 koduyla çıkar.
- `test_average.py`: `unittest` tabanlı 11 test — birim tarafında tamsayılar (1,2,3 → 2