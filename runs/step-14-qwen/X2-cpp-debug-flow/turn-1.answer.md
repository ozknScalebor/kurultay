Dosyaları inceleyip olası nedeni kontrol ediyorum.

Nedeni buldum — kodda bir hata var ve tarifi tam olarak belirttiğin belirtiyle uyuşuyor: açılıştan sonra ilk 8 örnek boyunca gösterilen ortalama gerçek değerden düşük çıkıyor, tampon dolduğunda kendiliğinden düzeliyor.

## Kök neden: `src/ring.hpp` içindeki `average()`

```cpp
double average() const {
  if (count_ == 0) return 0.0;
  double sum = 0.0;
  for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
  return sum / N;        // <-- hata burada
}
```

Toplam yalnızca **girilmiş olan** örnekler üzerinden (`count_` kadar eleman) hesaplanıyor, ama bölme **tampon kapasitesine** (`N`, filtrede 8) yapılıyor. Cihaz yeni açıldığında tampon henüz dolu olmadığı için ortalama `count_/8` oranında eksik çıkar.

Sayısal örnek (sensör gerçekten 100 ölçüyorsa, `Filter` → `Ring<8>`):

| Örnek sayısı | Gerçek ortalama | Ekranda görünen |
|---|---|---|
| 1 | 100 | 12,5 |
| 2 | 100 | 25 |
| 4 | 100 | 50 |
| 8 (tampon doldu) | 100 | 100 ✓ |

Yani değer ilk 8 örnek boyunca doğrusal olarak yükselir, 8. örnekten sonra doğru hale gelir — "ilk birkaç saniye düşük, sonra düzeliyor" belirtisiyle birebir örtüşüyor (örneklem hızına göre bu birkaç saniye sürer).

## Testler neden yakalamamış?

`tests/test_ring.cpp` ortalamayı yalnızca **tam dolu** halkada (`Ring<4>` için 4 örnek sonrası) ve boş halkada kontrol ediyor. Kısmen dolu durum (1–7 örnek) için hiç test yok, o yüzden bu hata testlerden geçiyor. `Filter` sınıfında ek bir sorun yok; sadece `ring_.average()` çağırıyor, hata tamamıyla `Ring::average()` içinde.

Düzeltme istediğinde tek satırlık değişiklik yeterli: `sum / N` yerine `sum / count_` (istersen kısmen dolu halkayı da kontrol eden bir test ekleyebilirim). Şimdilik hiçbir şeye dokunmadım.