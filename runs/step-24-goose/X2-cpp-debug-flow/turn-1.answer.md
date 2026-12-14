Dosya yapısı küçük görünüyor, hepsini okuyayım:

Buldum. Sorunun nedeni `src\ring.hpp` içindeki `average()` fonksiyonunda:

```cpp
double average() const {
    if (count_ == 0) return 0.0;
    double sum = 0.0;
    for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
    return sum / N;   // <-- burada
}
```

## Neden böyle davranıyor

Fonksiyon toplamı yalnızca halkadaki **mevcut** örnek sayısı (`count_`) kadar örnek üzerinden hesaplıyor, ama bölme işlemini **tam kapasite** (`N`, yani `Filter` içinde 8) ile yapıyor.

Cihaz daha yeni açıldığında halka henüz dolmamış oluyor (`count_ < 8`). Bu durumda ekrana yazılan değer, gerçek ortalamanın `count_/8` katı kadar küçük görünüyor:

| Örnek sayısı | Gerçek ort. (hepsi 10 gelirse) | Ekranda görünen |
|---|---|---|
| 1 | 10,0 | 10/8 = **1,25** |
| 2 | 10,0 | 20/8 = **2,5** |
| 4 | 10,0 | 40/8 = **5,0** |
| 8 | 10,0 | 80/8 = **10,0** ✓ |

Her yeni örnek geldikçe hata kademeli olarak azalıyor ve tam 8 örnek birikince `count_ == N` olduğu için değer "kendiliğinden düzeliyor" — gördüğünüz davranışın ta kendisi.

Doğrusu `sum / count_` olması gerekir (tam dolu halkada `count_ == N` olduğundan dolu durumda sonuç zaten aynı kalır; yani bu düzeltme doluyken hiçbir şeyi değiştirmez, sadece ilk birkaç saniyeyi düzeltir).

## Testler neden yakalamamış

`tests\test_ring.cpp` yalnızca iki uç durumu kontrol ediyor: **tam dolu** halka ve **boş** halka. Dolmamış (kısmi) halkanın ortalamasını hiç sorgulamıyor, bu yüzden hata testlerden kaçıyor.

Söylediğiniz gibi hiçbir şeye dokunmadım. İsterseniz düzeltmeyi ve kısmi halkayı da test eden bir vaka eklemeyi yapabilirim.