Nedeni bulundu: `src/ring.hpp:21-26` içindeki `average()` fonksiyonu.

```cpp
for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
return sum / N;
```

Toplamı yalnızca **mevcut** `count_` örnek üzerinden alıyor, ama bölerken halkanın tam kapasitesi `N` (Filtre'de 8) kullanılıyor. Cihaz yeni açıldığında halka kısmen doludur (`count_ < N`); örneğin ilk örneklemede ortalama `v/8` olarak görünür, ilk 8 örnekte de gerçek değerin `count_/8` katı kadar düşük çıkar. `count_ == N` olunca `sum / N` doğru hale gelir — ekranın birkaç saniye sonra kendiliğinden düzelmesi tam da bu yüzden. Doğrusu `sum / count_` olmalıydı.

Bu hata testlerden kaçmış çünkü `tests/test_ring.cpp` yalnızca **tam dolu** halkayı ve **boş** halkayı deniyor; kısmen dolu halka hiç test edilmiyor (ilk `count_` örneklik pencerede `eq(1.0, r.average(), ...)` gibi bir test bunu yakalardı).

Henüz hiçbir şeyi değiştirmedim; istersen düzeltip eksik test durumunu da ekleyebilirim.