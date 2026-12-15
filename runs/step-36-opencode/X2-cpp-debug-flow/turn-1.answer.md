Sebep bulundu: `src/ring.hpp:21-26` içindeki `average()`.

```cpp
for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
return sum / N;   // <-- hata burada
```

Toplama sadece **fiilen kayıtlı örnek sayısı kadar** (`count_`) ekliyor ama bölerken **halkanın tam kapasitesine** (`N`, ekrandaki filtre için 8) bölüyor.

- Cihaz açıldığında halka boş; ilk birkaç saniyede `count_ < N`. Örneğin 8'lik halkaya tek bir 100 değeri girildiğinde ekran `100 / 8 = 12,5` gösteriyor.
- Halka dolduktan sonra (`count_ == N`) bölme doğru hale geldiği için değer kendiliğinden "düzeliyor" — gördüğünüz belirtiyle bire bir örtüşüyor.

Doğrusu `return sum / count_;` (ya da halka dolana kadar ortalamayı göstermemek) olurdu. Testte bu bug yakalanmıyor çünkü `test_ring.cpp` halkayı doldurduktan sonra ölçüyor; boş/alınamamış durum için yalnız `count_ == 0` denendi. Henüz hiçbir şeyi değiştirmedim.