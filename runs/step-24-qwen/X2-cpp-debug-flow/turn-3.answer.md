İki düzenlemeyi yapıp testleri derleyeceğim. Önce düzeltme ve test:

Şimdi derleyip çalıştırıyorum (README'deki komutla):

Tamamdır — düzeltme yapıldı, test eklendi ve tüm testler geçti.

## Yapılan değişiklikler

1. **`src/ring.hpp`** — `average()` içindeki `return sum / N;` → `return sum / count_;` (hatanın kök nedeni).
2. **`tests/test_ring.cpp`** — Senaryonu birebir yansıtan yeni test:
   ```cpp
   olcum::Ring<4> partial;
   for (double v : {10.0, 20.0, 30.0}) partial.push(v);
   eq(20.0, partial.average(), "a partially filled ring");
   ```
   Eski kodla bu test düşerdi: `60 / 4 = 15 ≠ 20` → `FAIL`.

## Test sonucu (`g++ -std=c++17 -Wall -Isrc tests/test_ring.cpp`, çıkış kodu 0)

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   a partially filled ring      ← yeni test
ok   an empty ring
all tests passed
```

5/5 geçti. `Filter` (8 örnekli hareketli ortalama) bu halkayı kullandığı için açılıştaki düşük ortalama sorunu da bu tek satırla çözülmüş durumda: artık `count_` doluysa davranış aynı, dolmadan önce gerçek kısmi ortalama gösteriliyor.