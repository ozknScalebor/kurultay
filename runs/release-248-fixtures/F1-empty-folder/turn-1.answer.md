Klasör boş olduğu için ortalama aracını ve testini sıfırdan yazdım.

**Teslim edilen dosyalar (gerçek proje dosyaları):**
- `average.py`: Komut satırından verilen sayıların ortalamasını yazdıran küçük araç. `average(numbers)` fonksiyonu boş liste için `ValueError` fırlatır; `main(argv)` argüman yoksa stderr'e kullanım mesajı yazıp 2, sayıya çevrilemeyen girdi varsa `geçersiz sayı: <girdi>` yazıp 1, başarılıysa ortalamayı yazıp 0 döndürür. Çıktı `:g` ile biçimlendirilir (ör. `1 2 3` → `2`, `1 2 4