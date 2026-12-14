İlk birkaç saniyedeki düşük ortalamanın sebebini koddan araştırayım — okuma yapıp değişiklik yapmayacağım.

Nedenini buldum — kodda tek satırlık bir hata var, değişiklik yapmadım.

## Kök neden

`src\ring.hpp` içindeki `average()` toplamı, **mevcut örnek sayısına (`count_`) değil, her zaman ring'in tam kapasitesine (`N`) bölüyor**:

```cpp
double average() const {
    if (count_ == 0) return 0.0;
    double sum = 0.0;
    for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
    return sum / N;   // <- hata: count_ yerine N
}
```

## Belirtiyle birebir örtüşmesi

Cihaz açıldığında ring boş (`count_ = 0`) ve `Filter` 8 örneklik bir ring kullanıyor (`src\filter.hpp` içinde `Ring<8>`). Ekran ortalaması şöyle ilerler:

- 1. örnek geldikten sonra: gerçek değer X ise ekranda **X/8**
- 4. örnekten sonra: **X/2**
- 8. örnekten sonra: `count_ == N` olduğu için bölme artık doğru ve değer **kendiliğinden düzeliyor**

Yani "ilk birkaç saniye düşük, sonra toparlanıyor" tablosu tam olarak ilk 8 örnekleme periyoduna denk geliyor. Not: toplamaya sıfırlar karışmıyor (döngü `count_` eleman kadar dönüyor); sorun tamamen yanlış bölme teriminde.

## Neden testler yakalamıyor

`tests\test_ring.cpp` yalnızca **dolu** ring ("a full ring", "the oldest sample is pushed out") ve **boş** ring ("an empty ring") durumlarını sınıyor. `count_ < N` olan yarım dolu ara durum için hiç test yok — o durumda `sum / N` hep düşük çıkar. (`test_ring.cpp:23-26`)

## Önerilen düzeltme (henüz uygulamadım)

`return sum / count_;` yapmak yeterli; bu durumda `if (count_ == 0) return 0.0;` zaten sıfıra bölmeyi engelliyor. İsterseniz yarım dolu ring için de bir test ekleyerek düzeltebilirim — söylemeniz yeterli.