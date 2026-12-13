Nedenini buldum: `src/ring.hpp:25` — `average()` fonksiyonu toplamı yalnızca `count_` kadar örnek üzerinden hesaplıyor ama bölerken dizi kapasitesi `N`'e bölüyor:

```cpp
for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
return sum / N;   // olmalı: sum / count_
```

Cihaz açıldığında halka henüz dolmadığından `count_ < 8`; gösterilen ortalama, gerçek ortalamanın `count_/N` katı oluyor. Örneğin tek örnek geldiğinde değer ~8 kat düşük görünüyor; örnek sayısı 8'e yaklaşırken bu çarpan 1'e yaklaşıyor ve halka dolunca (yaklaşık 8 örnek = birkaç saniye) değer kendiliğinden düzeliyor. Belirtiyle birebir örtüşüyor.

Testler de bu hatayı yakalayamıyor çünkü `tests/test_ring.cpp` yalnızca dolu halka ve boş halka durumlarını kontrol ediyor; yarı dolu halka için test yok. Henüz hiçbir şeyi değiştirmedim — istersen düzeltmeyi (`sum / count_`) ve eksik test senaryosunu ekleyebilirim.