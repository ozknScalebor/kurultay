T1 tamamlandı: proje klasörüne iki gerçek proje dosyası eklendi.

- ortalama.py: komut satırından verilen sayıların aritmetik ortalamasını yazdıran küçük araç. `ortalama(sayilar)` fonksiyonu (boş liste için ValueError) ve `main(argv)` giriş noktası içerir; argüman yoksa veya sayısal olmayan girdi varsa stderr'e mesaj yazıp çıkış kodu 2 döndürür. Örnek: `python3 ortalama.py 10 20 30` -> `20.0`.
- test_ortalama.py: pytest kurulu olmadığı için standart kütüphane `unittest` ile yazılmış 9 test (tek/