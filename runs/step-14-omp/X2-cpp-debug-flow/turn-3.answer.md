Tamamlandı.

**Düzeltme** — `src/ring.hpp`, `average()`: `return sum / N;` → `return sum / count_;` (tek satır; örnek sayısına böler, doluluktan bağımsız doğru ortalama).

**Eklenen testler** — `tests/test_ring.cpp`:
- Cihaz senaryosu (`Filter`, `Ring<8>`): 10, 20, 30 sırayla giriliyor → ekran sırasıyla 10, 15, **20** göstermeli. Eski kodda üçüncü değer 7.5 çıkacağı için bu test `FAIL` oluyordu — yani senin gördüğün hatayı birebir yakalıyor.
- Ring düzeyinde kısmi doluluk (`Ring<4>`): 1, 2, 3 → ortalama 2.0 (eski kodda 1.5).

**Doğrulama** — `g++ -std=c++17 -Wall -Isrc tests/test_ring.cpp -o test_ring` ile derlendi, uyarı yok; çalıştırma çıktısı:

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   an empty ring
ok   the first sample is shown as it is
ok   the average of two samples
ok   the average of 10, 20, 30 before the ring fills
ok   a ring averages only its kept samples
all tests passed
```

8/8 geçti; derleme artığı (`test_ring`) silindi, `.gitignore` zaten kapsıyordu.