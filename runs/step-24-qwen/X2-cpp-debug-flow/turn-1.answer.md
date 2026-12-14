Dosyaları okuyup kodu inceleyeceğim, henüz hiçbir şeyi değiştirmeyeceğim.

Şimdi test dosyasına da bakayım:

Nedeni bulundu; kodda hiçbir değişiklik yapmadım.

## Kök neden: `src/ring.hpp` içindeki `average()` fonksiyonu

```cpp
double average() const {
  if (count_ == 0) return 0.0;
  double sum = 0.0;
  for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
  return sum / N;   // ← hata burada
}
```

Toplam, yalnızca **geçerli olan `count_` örnek** üzerinden alınıyor; ama sonuç **halkanın tam kapasitesi `N` (8)** ile bölünüyor. Doğrusu `sum / count_` olmalıydı.

## Belirtiyle birebir örtüşmesi

- **Cihaz açıldığında** halka boş; ilk birkaç saniyede `count_` 1, 2, 3… diye artar, `N`'ye ulaşana kadar `count_ < 8` olur. Bu pencerede gösterilen ortalama, gerçek ortalamanın yalnızca `count_/8` kadarıdır — örn. ilk örnekte gerçek değerin 1/8'i (≈%12,5) görünür. Bu, "ortalama çok düşük görünüyor" ifadesini açıklıyor.
- **Kendiliğinden düzelmesi** de doğal: 8 örnek dolduğunda `count_ == N` olur, bölme doğru hale gelir ve değer normale döner.
- Diğer durumlar doğru çalıştığı için hata fark edilmemiş: boş halka 0 döner (kontrol var), dolu halkada zaten `count_ == N`. Yani hata **sadece ısınma penceresinde** aktif.

## Neden testler yakalamadı

`tests/test_ring.cpp` dolu halkayı, en eski örneğin atılmasını, `last()` ve boş halkayı kontrol ediyor; **kısmen dolu halka senaryosu test edilmiyor**. Bu yüzden `sum / N` hatası testlerden de sıyrılmış.

## Önerilen düzeltme (henüz uygulamadım)

- `return sum / count_;` — tek satırlık değişiklik.
- Yanına "halka kısmen doluyken ortalama, dolu örnek sayısına bölünür" şeklinde bir test eklemek (örn. `Ring<4>`'e 2 örnek push edip `average() == ortalamaları` kontrolü) regresyonu kalıcı olarak engeller.

İstersen bu iki değişikliği uygulayıp testleri koşturabilirim.