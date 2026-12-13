pytest yok; testi Python'un yerleşik `unittest` modülüyle yazacağım.

Hazır. `python ortalama.py 4 8 15` → `9.0` yazıyor; 7 testin tamamı geçti.

- `ortalama.py` – CLI aracı (`ortalama`, `sayiya_cevir`, `main`)
- `test_ortalama.py` – `unittest` tabanlı testler (`python -m unittest discover` ile çalışır)