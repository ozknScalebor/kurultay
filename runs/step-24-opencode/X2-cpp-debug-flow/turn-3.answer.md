Şimdi bu durumu yakalayan testi ekliyorum (mevcut test stilinde):

Düzeltildi ve testler geçti:

- **Düzeltme**: `src/ring.hpp:25` — `return sum / N;` → `return sum / count_;` (bölen artık dolu eleman sayısı)
- **Yeni testler** (`tests/test_ring.cpp`):
  - "a ring that is not full yet": sizin senaryonuz — 10, 20, 30 push edince ortalama 20 olmalı
  - "the filter after one sample": Filtre tek örnek ile kendi değerini döndürmeli
- **Derleme**: `g++ -std=c++17 -Wall -Isrc tests/test_ring.cpp` — uyarısız derlendi
- **Sonuç**: 6 testin tamamı geçti, `all tests passed`