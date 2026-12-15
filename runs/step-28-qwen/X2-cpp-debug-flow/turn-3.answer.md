Onay geldiği için şimdi düzeltiyorum: bölen hatası (`src/ring.hpp`), bu durumu yakalayan testler (`tests/test_ring.cpp`), sonra derleyip çalıştıracağım.

Düzeltme ve testler yerinde. Şimdi derleyip çalıştırıyorum.

Tüm testler geçti. Geçici çalıştırma dosyasını temizleyip hafıza kaydını güncelliyorum.

Hafıza gövdesindeki "onay bekliyor" kısmını da uygulanmış haliyle güncelliyorum.

Tamamlandı — düzeltme uygulandı, testler geçti.

## Yapılan değişiklikler

**1. Hata düzeltmesi — `src\ring.hpp` satır 25:**
```cpp
return sum / N;        // eski: kapasiteye bölüyordu
return sum / count_;   // yeni: dolan örnek sayısına bölüyor
```
Satır 20'deki yorumun söylediği davranış ("the mean of the samples kept") artık kodla birebir örtüşüyor. Ring dolduğunda `count_ == N` olduğundan dolu halkadaki davranış değişmedi.

**2. Bu durumu yakalayan yeni testler — `tests\test_ring.cpp`:**
- `a partially filled ring`: 10, 20, 30 ile dolmamış `Ring<4>` ortalaması → 20 bekliyor (eski kodda 15 çıkardı)
- `filter warm-up, one/two/three samples`: senin cihaz senaryosunun birebir kopyası — `Filter`'a 10, 20, 30 beslenince sırayla **10, 15, 20** bekliyor (eski kodda 1.25, 3.75, **7.5** çıkardı)

## Derleme ve çalıştırma sonucu

`g++ -std=c++17 -Wall -Isrc` ile derlendi, uyarı yok, çıkış kodu 0:

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   a partially filled ring
ok   an empty ring
ok   filter warm-up, one sample
ok   filter warm-up, two samples
ok   filter warm-up, three samples
all tests passed
```

Mevcut 3 test de geçti — dolu halkada davranış değişmediğini doğruluyor. Geçici derleme çıktısını sildim; projede yalnızca istediğin iki değişiklik var (`src\ring.hpp`, `tests\test_ring.cpp`). Artık açılışta ekran, ilk örnekten itibaren dolan örneklerin gerçek ortalamasını gösterecek.