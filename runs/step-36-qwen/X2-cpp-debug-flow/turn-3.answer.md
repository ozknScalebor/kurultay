İki adımda yapacağım: önce yakalayan testi ekleyip eski kodla çalıştırarak testin hatayı gerçekten yakaladığını göstereceğim, sonra düzeltmeyi uygulayıp testlerin geçtiğini doğrulayacağım.

Test eklendi. Şimdi eski (düzeltilmemiş) kodla derleyip çalıştırıyorum — yeni testin başarısız olması gerekiyor:

Test tam olarak gözlemlenen hatayı üretti: `expected 20, got 7.5`. Yani yeni test bug'ı yakalıyor. Şimdi düzeltmeyi uyguluyorum:

Tüm testler geçti. Derleme çıktısı olan `test_ring.exe` yardımcı dosya olduğu için temizliyorum:

Hafıza kaydı artık güncel değil (düzeltme artık uygulandı); onu güncelleyip sonucu raporlayacağım.

Tamamdır. Yapılanlar ve sonuç:

## Düzeltme

- `src\ring.hpp` (25. satır): `return sum / N;` → `return sum / count_;` — ortalama artık mevcut örnek sayısına bölünüyor.

## Eklenen testler (`tests\test_ring.cpp`)

- `a partially filled ring averages over its samples` — `Ring<8>` içine 10, 20, 30 push edip ortalamanın 20 olmasını bekliyor.
- `the screen average while the ring fills up` — aynı senaryoyu ekrana giden değer üzerinden, `Filter` ile test ediyor (`add` dönüş değeri 20 olmalı).

## Test sonuçları

**Düzeltmeden önce** (testin hatayı gerçekten yakaladığını göstermek için çalıştırdım):

```
FAIL a partially filled ring averages over its samples: expected 20, got 7.5
FAIL the screen average while the ring fills up: expected 20, got 7.5
2 test(s) failed
```

Yeni testler tam olarak sizin ekranda gördüğünüz 7,5 değerini üretti — bug doğrulandı.

**Düzeltmeden sonra:**

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   an empty ring
ok   a partially filled ring averages over its samples
ok   the screen average while the ring fills up
all tests passed
```

6/6 test geçti (derleme `g++ -std=c++17 -Wall -Isrc`, uyarı yok, çıkış kodu 0). Geçici derleme çıktısı `test_ring.exe` silindi; projede yalnızca düzeltme ve testler kaldı.