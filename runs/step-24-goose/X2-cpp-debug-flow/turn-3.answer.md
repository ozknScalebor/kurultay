Test dosyası düzenlendi; `ring.hpp` eşleşmedi (muhtemelen satır sonu farkı). Tek satırlık bir eşleşmeyle tekrar deniyorum:

Düzeltme tamam. Şimdi derleyip çalıştırıyorum:

Testler geçti. Küçük bir iyileştirme yapayım: yakalama testini cihazla birebir aynı senaryoya (`Ring<8>`, yani 60/8 = 7,5) çevireyim ki test tam olarak rapor ettiğiniz vakayı doğruluyor olsun:

Tamamlandı. Sonuç: **tüm testler geçti.** ✅

## Yapılan değişiklikler

**1. Düzeltme — `src\ring.hpp`** (tek satır):
```cpp
return sum / count_;   // önce: return sum / N;
```

**2. Yeni test — `tests\test_ring.cpp`**: Sizin rapor ettiğiniz senaryonun aynısı, cihazdakiyle aynı boyutta halkayla:
```cpp
olcum::Ring<8> partial;  // same size as the Filter on the device
partial.push(10.0);
partial.push(20.0);
partial.push(30.0);
eq(20.0, partial.average(), "a partially filled ring (60/8 must not give 7.5)");
```

## Derleme ve çalıştırma

```
g++ -std=c++17 -Wall -Isrc tests\test_ring.cpp -o test_ring.exe

ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   a partially filled ring (60/8 must not give 7.5)
ok   an empty ring
all tests passed
```

Not: Bu testi eski kodda çalıştırsaydık `15` yerine `7.5` beklenirdi ve "FAIL" ile düşerdi — yani test artık bu hatayı yakalıyor. Dolu halka davranışı değişmedi (`count_ == N` olduğunda aynı bölme), mevcut tüm testler geçmeye devam etti.