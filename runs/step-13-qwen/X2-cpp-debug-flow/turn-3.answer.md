Önce `src/ring.hpp` içindeki bölmeyi düzelteceğim, sonra yarım dolu halkayı kontrol eden testi ekleyeceğim.

Şimdi test dosyasına yarım dolu halka senaryolarını ve cihazdaki tam olayı (10, 20, 30 → 20) kontrol eden testleri ekliyorum.

Şimdi derleyip çalıştırıyorum (çalışma dizinini kirletmemek için çıktıyı geçici klasöre alıyorum).

Düzeltme tamamlandı, tüm testler geçti.

**Yapılan değişiklikler:**

1. **Düzeltme** — `src/ring.hpp:30`: `average()` artık toplamı kapasite `N` yerine mevcut örnek sayısı `count_`'a bölüyor:
   ```cpp
   return sum / count_;   // önceden: sum / N
   ```

2. **Yeni testler** — `tests/test_ring.cpp`: Yarım dolu halkanın üç durumu (1, 2 ve 3 örnek) ve cihazdaki birebir senaryo eklendi:
   ```cpp
   olcum::Filter boot;
   boot.add(10.0);
   boot.add(20.0);
   eq(20.0, boot.add(30.0), "the screen average after boot (10, 20, 30)");
   ```

**Test sonucu** (`g++ -std=c++17 -Wall` ile derlendi, çıktı geçici klasörde):

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   an empty ring
ok   a partially filled ring with one sample
ok   a partially filled ring with two samples
ok   a partially filled ring with three samples
ok   the screen average after boot (10, 20, 30)
all tests passed
```

Mevcut testler aynen geçmeye devam ediyor; eklenen 4 test de geçti. Eski kodda olsaydık "screen average after boot" testi `20` yerine `7.5` alıp başarısız olurdu — yani artık bu hatayı yakalıyor. Artık açılıştan sonraki ilk saniyelerde ekran örneğinizin gerçek ortalamaını gösterecek (ilk örnekte 10, üçüncüde 20).