Nedeni `src/ring.hpp:21-26` içindeki `average()` fonksiyonunda:

```cpp
for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
return sum / N;   // <-- hata: N değil count_ olmalı
```

Fonksiyon toplamı yalnızca dolu olan `count_` eleman üzerinden hesaplıyor, ama bölerken ringin tam kapasitesi olan `N`'ye (8) bölüyor. Cihaz yeni açıldığında ring henüz dolmadığı için (`count_ < N`) sonuç gerçek değerden `count_/N` oranında küçük çıkıyor:

- 1. örnek: değer ≈ gerçek değerin %12,5'i (v/8)
- 4. örnek: %50
- 8 örnek dolunca `count_ == N` olduğu için kendiliğinden düzeliyor

Bu da ekranda ilk birkaç saniye düşük ortalama, sonra kendiliğinden düzelme belirtisiyle tam uyumlu. Üstelik 20. satırdaki yorum da ("The mean of the samples kept") bölenin `count_` olması gerektiğini söylüyor. Ayrıca `tests/test_ring.cpp` içindeki testler bu durum yakalanmamış görünüyor — ring dolmadan önceki ortalamaları kontrol eden bir test yok.

İstersen düzeltmeyi ve eksik testi ekleyebilirim; henüz hiçbir şeyi değiştirmedim.