T1 tamamlandı.

**Eklenen dosyalar**
- `average.py`: Komut satırından verilen sayıların aritmetik ortalamasını hesaplayan küçük CLI aracı. `parse_numbers()` argümanları float'a çevirir, `average()` ortalamayı döndürür, `main()` ise sonucu stdout'a yazar (ör. `python average.py 1 2 3 4` → `2.5`). Argüman yoksa veya sayı olmayan bir argüman varsa stderr'a `Hata: ...` yazıp çıkış kodu 1 döndürür; başarılı çalıştırmada çıkış kodu 0'dır. Dosya çalıştırılabilir (chmod +x) ve shebang içerir.
- `test_av