Hazır. 8 testin hepsi geçiyor, araç da doğru çalışıyor.

- `ortalama.py` – `python ortalama.py 1 2 3 4` → `2.5` (boş veya geçersiz girdide hata mesajı, çıkış kodu 1)
- `test_ortalama.py` – standart `unittest` ile; `python -m unittest` ile çalıştırılır

Not: Hata mesajlarındaki Türkçe karakterler Windows konsolunun varsayılan kodlaması (cp1254/cp857) nedeniyle bozuk görünebilir; PowerShell'de `chcp 65001` veya `$OutputEncoding` ayarıyla düzeltilir.