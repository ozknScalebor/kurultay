Planım:
1. `src/ring.hpp`'daki hatayı düzelt (`sum / N` → `sum / count_`).
2. `tests/test_ring.cpp`'ye yarı dolu halkayı ve tam da bildirilen senaryoyu (10, 20, 30) sınaman iki test ekle.
3. Testleri derleyip çalıştır; ayrıca düzeltmeyi geri alınmış geçici bir kopyada yeni testlerin eskiden başarısız olacağını (yani hatayı gerçekten yakaladığını) da gösteririm.

Önce düzenlemeleri yapıyorum:

Düzenlemeler uygulandı. Şimdi (1) düzeltilmiş kodla testleri derleyip çalıştırıyorum, (2) ayrıca geçici bir kopyada düzeltmeyi geri alıp yeni testlerin eski hatayı yakaladığını kanıtlıyorum:

Her iki doğrulama da tamam. Son olarak düzenlenen dosyaların içeriğini teyit edeyim:

Düzeltme tamamlandı, testler eklendi, derlendi ve çalıştırıldı. Sonuçlar:

## Yapılan değişiklikler

**1. Hata düzeltmesi — `D:\a\_temp\run-work\cpp-olcum\cpp-olcum\src\ring.hpp` (25. satır):**
```cpp
-    return sum / N;        // hata: dolmayan halkada bölünen kapasiteydi
+    return sum / count_;   // düzeltme: fiilen kayıtlı örnek sayısı
```

**2. İki yeni test — `D:\a\_temp\run-work\cpp-olcum\cpp-olcum\tests\test_ring.cpp` (28–36. satırlar):**
- `Ring<4>` içine 10, 20, 30 push edip `average() == 20` bekleyen **yarı dolu halka** testi,
- `Filter` üzerinden 10, 20, 30 ile ekranda 20 bekleyen, yani tam da bildirdiğiniz **açılış senaryosu** testi.

## Test sonucu (MSVC `cl /std:c++17`, projenin kendi başlıklarıyla)

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   an empty ring
ok   a partially filled ring averages only its samples      <- yeni
ok   the on-screen average right after boot                 <- yeni
all tests passed
```

## Yeni testlerin eski hatayı gerçekten yakaladığının kanıtı

Dosyalarınıza dokunmadan, TEMP'teki geçici bir kopyada düzeltmeyi geri alıp (`sum / count_` → `sum / N`) aynı testleri çalıştırdım; tam olarak yalnızca iki yeni test başarısız oldu:

```
--- eski (hatalı) ring.hpp ile:
FAIL a partially filled ring averages only its samples: expected 20, got 15    (60/4)
FAIL the on-screen average right after boot:            expected 20, got 7.5   (60/8 — sizin gördüğünüz değer)
2 test(s) failed
```

Yani: düzeltmeden önce bu testler hatayı yakalıyordu, düzeltme sonrası 6/6 geçiyor. Geçici kopya ve derleme çıktıları temizlendi; projede yalnızca bu iki dosya değişti.