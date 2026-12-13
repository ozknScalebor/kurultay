Şimdi derleyip çalıştırıyorum:

Testin beklentisinde kendi hatam var: kısmi halkaya 10 ve 20 push ettim (iki örnek), ortalamaları 15'tir — 20 değil. Beklentiyi düzeltiyorum:

Düzeltme tamam, testler geçiyor:

- **Düzeltme:** `src/ring.hpp:25` artık `sum / count_` ile bölüyor (eski hali `sum / N` idi).
- **Eklenen testler:** yarı dolu halka (`Ring<8>`'e 10, 20 → ortalama 15) ve senin bildirdiğin senaryo (`Filter` üzerinden 10, 20, 30 → ekranda 20).
- İlk çalıştırmada eklediğim testte kendi beklenti hatam çıktı (iki örnekten 20 beklemiştim, doğrusu 15); düzeltip yeniden derledim.

Sonuç (g++ -std=c++17 -Wall):

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   an empty ring
ok   a partially filled ring
ok   the screen average before the ring is full
all tests passed
```