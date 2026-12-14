Düzeltmeyi ve testi uygulayıp derleyeceğim.

Şimdi derleyip çalıştırıyorum.

Testler geçti — derleme çıktısını temizliyorum.

Düzeltme tamamlandı, tüm testler geçti:

**Yapılan değişiklikler**
- `src\ring.hpp` — `average()` artık toplamı kapasite `N` yerine mevcut örnek sayısı `count_`'a bölüyor.
- `tests\test_ring.cpp` — Sizin bildirdiğiniz senaryoyu yakalayan test eklendi: `Ring<8>` içine 10, 20, 30 pushing edilip ortalamadan 20 bekleniyor ("a partially filled ring"). Eski koddada bu test `60/8 = 7.5` çıkacağı için düşerdi.

**Test sonucu** (`g++ -std=c++17 -Wall -Isrc`, tümü geçti, çıkış kodu 0):

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   a partially filled ring
ok   an empty ring
all tests passed
```

Geçici derleme çıktısını (`test_ring.exe`) sildim; projede yalnızca bu iki değişiklik var.