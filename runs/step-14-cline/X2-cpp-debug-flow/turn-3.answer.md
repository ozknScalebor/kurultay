Planım: (1) `ring.hpp`'de `sum / N` → `sum / count_` düzeltmesi, (2) `test_ring.cpp`'ye hem birim düzeyinde "kısmen dolu halka" testi hem de senin bildirdiğin {10, 20, 30} senaryosunun Filter düzeyindeki regresyon testi, (3) derleyip çalıştırma, (4) dosyaları son kez kontrol. Şimdi iki düzeltmeyi de uyguluyorum:

Her iki yama da uygulandı. `.gitignore` zaten `test_ring.exe`'yi kapsıyor; README'deki komutun aynısıyla derleyip çalıştırıyorum:

Tüm testler geçti. Son olarak düzenlenen dosyaları doğrulayıp, derleme artığını (exe) temizliyorum:

Düzeltme tamamlandı, testler derlendi ve **hepsi geçti**. Sonuç:

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   an empty ring
ok   a partially filled ring                <- yeni test
ok   the startup average of 10, 20, 30      <- yeni test
all tests passed
```

## Yapılan değişiklikler

**1. Hata düzeltmesi — `src\ring.hpp` (25. satır)**

```cpp
- return sum / N;
+ return sum / count_;
```

Ortalama artık halkadaki **mevcut örnek sayısına** bölünüyor. Dolmamış halkada düşük gösterim sorunu ortadan kalktı; halka dolduğunda davranış zaten aynıydı (`count_ == N`), dolayısıyla sabit durumda hiçbir değişiklik yok.

**2. İki yeni regresyon testi — `tests\test_ring.cpp` (28–35. satırlar)**

- `a partially filled ring`: `Ring<4>` içine {1, 2} push'lanınca ortalama **1.5** olmalı (eski kodda 0.75 çıkıyordu).
- `the startup average of 10, 20, 30`: senin bildirdiğin senaryonun birebir Filter düzeyindeki hâli; üçüncü örnekten sonra dönüş **20.0** olmalı (eski kodda 7.5 çıkıyordu — ekranda gördüğün değer).

Her iki test de eski kodda kırmızı olurdu (önceki adımlarda 0.75 ve 7.5 çıktılarını canlı göstermiştik), yeni kodda yeşil. Yani bahsettiğin durum artık test takımı tarafından yakalanıyor.

## Doğrulama

- README'deki komutun aynısıyla derledim: `g++ -std=c++17 -Wall -Isrc tests/test_ring.cpp -o test_ring` — uyarı yok, `all tests passed` (6/6).
- Derleme artığını (`test_ring.exe`) temizledim; klasörde yalnızca kaynak dosyalar var (`.gitignore` zaten exe'yi kapsıyordu). Düzenlenen iki dosyanın son içeriğini okuyarak teyit ettim.

Not: `filter.hpp` değişmedi — hata `Ring::average()` içindeydi ve düzeltme orada; `Filter` bu düzeltmeden otomatik olarak faydalanıyor.