Proje klasörü boşken, aşağıdaki dosyalar oluşturuldu:

1. **ortalama.py** – Komut satırı aracı. `python ortalama.py 1 2 3 4` çıktısı `2.5` verir. Argparse kullanılarak `nargs="+"` zorunlu sayı argümanı; geçersiz girişte stderr'ye Türkçe hata mesajı ve çıkış kodu 2. `hesapla()` fonksiyonu boş liste için `ValueError` fırlatır.

2. **test_ortalama.py** – 9 birim testi:
   - `test_tam_sayilarin_ortalamasi` (2,4,6 → 4.0)
   - `test_ondalik_sayilarin_ortalamasi` (1.5,2.5,4.0 → 8/3 ≈ 2.6667)
   - `test