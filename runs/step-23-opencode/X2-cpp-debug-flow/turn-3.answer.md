Düzelttim, derledim, çalıştırdım — tüm testler geçti (exit=0):

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   a partially filled ring
ok   the screen value while the ring is still filling
ok   an empty ring
all tests passed
```

Yapılanlar:
- `src/ring.hpp:25` — `sum / N` → `sum / count_` (hatanın kendisi)
- `tests/test_ring.cpp:26-33` — senaryoyu yakalayan iki yeni test: kısmen dolu halka (10, 20, 30 → 20) ve senin gördüğün ekran durumu birebir (`olcum::Filter` ile 3 örnek sonrası ortalama 20; hatalı kodda 7.5 çıkacağı için test FAIL edecekti)

Derleme: README'deki komutla `g++ -std=c++17 -Wall -Isrc`, uyarı yok.