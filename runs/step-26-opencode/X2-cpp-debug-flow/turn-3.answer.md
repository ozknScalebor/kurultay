g++ mevcut. Testi derleyip çalıştırıyorum — derleme çıktısını projeye değil geçici klasöre alıyorum:

Düzelttim ve test geçti:

- **Düzeltme:** `src/ring.hpp:25` artık `sum / count_` ile bölüyor.
- **Yeni test:** `tests/test_ring.cpp` içine "a partially filled ring" testini ekledim — 10, 20, 30 değerlerini 8'lik halkaya push edip ortalamanın 20 olmasını bekliyor. Eski kodda bu test 7,5 dönüp düşerdi, yani hatayı yakalar.
- **Sonuç:** g++ 15.2 ile `-Wall` uyarısız derlendi, 5 testin tamamı geçti (`all tests passed`). Oluşturduğum geçici derleme çıktısını sildim.