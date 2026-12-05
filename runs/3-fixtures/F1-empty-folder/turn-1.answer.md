Boş klasöre komut satırı aracı ve testini yazdım:

- **ortalama.py**: `ortalama(sayilar)` fonksiyonu (boş listede ValueError) ve `main(argv)`. Kullanım: `python3 ortalama.py 1 2 3` → `2.0`. Argüman yoksa stderr'e kullanım yazıp 2, sayıya çevrilemeyen argümanda "geçersiz sayı: ..." yazıp 1, aksi halde 0 çıkış kodu döner. Sonuç float'ın tam hassasiyetiyle yazdırılır (`1 2 4` → `2.3333333333333335`).
- **test_ortalama.py**: 11 test — ortalama hesabı (pozitif, negatif, tek eleman, ondalıklı), boş li