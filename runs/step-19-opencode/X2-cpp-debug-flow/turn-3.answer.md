Düzelttim ve testler geçti:

- **Düzeltme:** `src/ring.hpp:25` — `average()` artık toplamı `N` yerine `count_`'e bölüyor (yorumdaki "kept samples" sözüyle de artık tutarlı).
- **Yeni testler** (`tests/test_ring.cpp`): yarım dolu `Ring<8>` (10, 20, 30 → 20 bekler) ve senaryonu birebir kapsayan `Filter` testi (`f.add(30.0)` çağrısının dönüşü 20 bekler). Düzeltmeden önce ikisi de `expected 20, got 7.5` ile düşerdi.
- **Derleme/çalıştırma:** `g++ -std=c++17 -Wall -Isrc tests/test_ring.cpp` ile uyarısız derlendi; 6 testin tamamı `ok`, `all tests passed`.