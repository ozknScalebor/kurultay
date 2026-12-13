Düzeltmeyi yapmadan önce test dosyasının tamamını okuyup mevcut stile uygun ekleyeceğim.

Test dosyasının stilini gördüm (`eq` yardımcısı, düz main). Şimdi hem düzeltmeyi hem de bu durumu yakalayan testleri ekliyorum:

Düzeltme ve testler eklendi. Şimdi test paketini derleyip çalıştırıyorum ve cihazdaki senaryoyu (10, 20, 30) tekrar simüle ediyorum:

Son olarak değiştirdiğim dosyaların nihai halini doğrulayayım:

Düzeltme tamamlandı, testler geçti. Sonuçlar:

## Yapılan değişiklikler

**1. Hata düzeltmesi — `src\ring.hpp` (satır 25):**
```cpp
- return sum / N;       // hatalı: kapasiteye bölüyordu
+ return sum / count_;  // dolu olan örnek sayısına bölüyor
```
`average()`'ın yorumu ("The mean of the samples kept") zaten bu davranışı tarif ettiği için yorumda değişiklik gerekmedi.

**2. `tests\test_ring.cpp`'ye 5 yeni kontrol eklendi** (mevcut `eq` stiliyle):
- `a ring with a single sample` — tek örnek: ortalama örneğin kendisi olmalı (hata bunu 1/4'e düşürüyordu)
- `a partially filled ring` — 1, 2, 3 → ortalama 2.0 (hata 1.5 üretiyordu)
- Cihazda gördüğün senaryonun birebir regresyon testi (`Filter`, 8'lik ring):
  - `the screen shows the first sample alone` — 10 → 10.0
  - `two samples average over the two` — 10, 20 → 15.0
  - `10, 20, 30 average to 20 while the ring fills` — **10, 20, 30 → 20.0** (hata 7.5 üretiyordu; eski kodla bu testler FAIL olurdu)

## Test sonucu

`g++ 15.2.0 -std=c++17 -Wall` ile derlendi (uyarı yok), çalıştırıldı:

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   an empty ring
ok   a ring with a single sample
ok   a partially filled ring
ok   the screen shows the first sample alone
ok   two samples average over the two
ok   10, 20, 30 average to 20 while the ring fills
all tests passed
```

9/9 test geçti. Ek olarak cihaz senaryosunu (10, 20, 30) düzeltilmiş kodla tekrar simüle ettim; ekranda artık sırasıyla **10.00, 15.00, 20.00** görünüyor — beklediğin 20 dahil.

Repo dışında bir şey değişmedi; derleme çıktıları `%TEMP%\olcum-demo` klasöründe, çalışma dizininde sadece `src\ring.hpp` ve `tests\test_ring.cpp` güncellendi. Açılıştaki "ilk birkaç saniye düşük ortalamalar" sorunu bu tek satırlık düzeltmeyle kalkıyor.