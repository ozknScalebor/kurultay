Nedenini buldum: `src/ring.hpp:21-26` içindeki `average()` fonksiyonu. Toplamayı yalnızca dolu olan `count_` örnek üzerinden yapıyor, ama bölmeyi sabit `N`'ye (yani 8'e) yapıyor:

```cpp
for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
return sum / N;   // burada count_ olmalı
```

Açıldıktan sonraki ilk saniyelerde halka henüz dolmadığı için `count_ < 8`; bu durumda gösterilen değer gerçek ortalamanın yaklaşık `count_/8` katı oluyor, yani düşük görünüyor. Halka doldukça `count_ == N` olduğundan değer kendiliğinden doğru seviyeye oturuyor — belirttiğin belirtiyle birebir örtüşüyor.

Testler bunu yakalamıyor çünkü `tests/test_ring.cpp:22-24`'teki "full ring" durumu zaten doğru, "empty ring" ise 0 için erken dönüyor (`src/ring.hpp:22`); yarım dolu halka senaryosu test edilmemiş. İstersen düzeltmeyi ve yarım dolu halka için bir test eklemeyi yapabilirim.