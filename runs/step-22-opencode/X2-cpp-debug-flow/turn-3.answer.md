Düzelttim ve testler geçti:

- **Düzeltme** (src/ring.hpp:25): `return sum / N;` → `return sum / count_;`
- **Yeni testler** (tests/test_ring.cpp): kısmen dolu ring (10, 20, 30 → 20) ve senin senaryonu birebir yansıtan açılış testi (`Filter` ile 10, 20, 30 → 20).
- **Sonuç**: `g++ -std=c++17 -Wall` ile derlendi, 6/6 test `ok`:

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   a partially filled ring
ok   the screen average at startup
ok   an empty ring
all tests passed
```

Not: Eski kodla bu iki yeni test düşerdi (60/4=15 ve 60/8=7,5 çıkar), yani hatayı artık yakalıyorlar.