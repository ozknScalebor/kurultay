g++ mevcut. Şimdi düzeltmeyi ve testi ekliyorum:

Düzeltme ve test tamamlandı:

- **Düzeltme:** `src/ring.hpp:25` — `average()` artık toplamı fiilen kayıtlı örnek sayısına (`count_`) bölüyor; daha önce tam kapasiteye (`N`) bölüyordu.
- **Test:** `tests/test_ring.cpp`'ye senaryonuzun aynısı eklendi — 8'lik halkaya 10, 20, 30 girilince ortalama **20** olmalı (bug'lı kodda 7,5 çıkıyordu). Ayrıca kısmi halkada `last()` için de kontrol var.
- **Sonuç:** g++ 15.2 ile `-std=c++17 -Wall` derlendi, çalıştırıldı — 6 testin tümü geçti: `all tests passed`. Derleme çıktısı geçici klasördeydi, temizlendi; projede yalnız istediğiniz iki değişiklik kaldı.