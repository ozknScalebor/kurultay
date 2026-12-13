Dosyaları inceleyip olası nedeni bulmaya çalışacağım; hiçbir şeyi değiştirmeyeceğim.

Nedeni bulundu: `average()` kısmen dolmuş halkada toplamı **kapasiteye** bölüyor, mevcut örnek sayısına değil.

`src/ring.hpp:24-31`:

```cpp
double average() const {
    if (count_ == 0) return 0.0;
    double sum = 0.0;
    for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
    return sum / N;   // <-- hata: count_ yerine N
}
```

Toplam döngüsü yalnızca `count_` adet örnek üzerinden gidiyor, ama sonuç `N`'ye bölünüyor. Cihaz `Filter` içinde `Ring<8>` kullandığı için (`src/filter.hpp:13`):

- Açılıştan sonra gelen ilk örnek ekranda gerçek değerinin **1/8'i** olarak görünür.
- 2. örnekte ~2/8'i, 3. örnekte ~3/8'i… böylece ilk 8 örnek boyunca ortalama her seferinde gerçektekinden düşük çıkar.
- Halka 8 örnekle dolduğunda `count_ == N` olduğu için bölme doğru sonucu verir — yani **birkaç saniye sonra kendiliğinden düzelir**. Belirttiğiniz semptomla birebir örtüşüyor.

Bunu testlerin yakalamamasının nedeni de bu: `tests/test_ring.cpp` sadece dolu halkayı (`count_ == N`), en eski örneğin atılmasını ve boş halkayı (`count_ == 0` için `0.0` özel durumu) kontrol ediyor; **yarım dolu** duruma hiç test yok. Bu yüzden hata testlerden kaçıyor.

Ek bir not (bu sorununla doğrudan ilgisi yok): `count_ == 0` iken `last()` çağrılırsa `data_` sıfırla başlatıldığı için 0 döner, patlamaz — ama anlamlı bir değer de değildir.

Söylediğiniz gibi hiçbir şeyi değiştirmedim. Düzeltme isterseniz tek satırlık değişiklik (`sum / count_`) ve buna bir "yarım dolu halka" testi yeterli olur.