Kodu okuyup inceleyeceğim — önce filtre ve ring dosyalarına bakıyorum.

Nedeni bulundu: `Ring::average()` içinde bölme işlemi yanlış sayıya yapılıyor. Hâlen bir şeyi değiştirmedim.

## Kök neden

`src\ring.hpp` satır 25:

```cpp
double average() const {
  if (count_ == 0) return 0.0;
  double sum = 0.0;
  for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
  return sum / N;          // <-- hata burada: N (kapasite) değil, count_ olmalı
}
```

Toplam sadece **dolu olan** örneklerden (`count_` kadar) hesaplanıyor, ama bölme hep ringin toplam kapasitesine (**N = 8**, `filter.hpp`) yapılıyor. Yani ortalama aslında `gerçek_ortalama × count_ / 8` olarak çıkıyor.

## Ekrandaki belirtiyle birebir örtüşmesi

Cihaz açıldığında ring boş başlıyor ve her ölçümde bir örnek ekleniyor. Sensör sürekli örneğin 100.0 okusa:

| Örnek sayısı (count_) | Ekranda görünen |
|---|---|
| 1 | 12.5 |
| 2 | 25.0 |
| 4 | 50.0 |
| 7 | 87.5 |
| 8 (ring doldu) | 100.0 ✓ |

Ring 8 örnekle dolduğunda `count_ == N` olduğu için formül kendiliğinden doğru hale geliyor — bu da "ilk birkaç saniye düşük, sonra düzeliyor" şeklindeki gözlemi tam açıklıyor. Örnekleme hızına göre bu ısınma süresi, 8 örneğin dolmasına kadar sürüyor.

## İki destekleyici bulgu

- Satır 20'deki yorum zaten doğru davranışı söylüyor: *"The mean of the samples kept"* — kod kendi yorumuyla çelişiyor. Düzeltme tek kelimelik: `return sum / count_;`.
- Testler bu hatayı yakalayamıyor: `tests\test_ring.cpp` yalnızca **tam dolu** ringi ("a full ring") ve **boş** ringi ("an empty ring") test ediyor. Tam doluda `count_ == N` olduğu için sonuç doğru çıkıyor; kısmi dolu (ısınma) durumu hiç kapsanmamış.

Bir düzeltme istersen `average()` içindeki bölmeyi `count_` yapmak ve testlere kısmi dolu ring senaryosu eklemek yeterli olur — sen onaylamadan hiçbir değişiklik yapmıyorum.