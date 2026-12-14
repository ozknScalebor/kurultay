Sebep: `src/ring.hpp:25` — `average()` toplamı `count_` yerine sabit `N`'ye bölüyor:

```cpp
for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
return sum / N;
```

Cihaz açıldığında halka boş; ilk saniyelerde `count_` 1–7 arasında. Örneğin tek örnek 80 gelirse ortalama `80/8 = 10` gösteriyor; `count_` dolana kadar değer düşük kalıyor. Halka tamamen dolunca (`count_ == N`) bölme doğru hale geldiği için birkaç saniye sonra kendiliğinden düzeliyor — gördüğün belirti tam bununla örtüşüyor.

Doğrusu `sum / count_` olması (testlerde `count_ < N` durumu hiç denenmediği için de yakalanmamış). İstediğin zaman düzeltebilirim; henüz hiçbir şeye dokunmadım.