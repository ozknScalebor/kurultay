Sorunu düzeltiyorum ve bir test ekliyorum.

Şimdi derleyip çalıştırıyorum. Çıktıyı proje dışındaki geçici klasöre yazacağım, böylece projede sadece kod değişiklikleri kalır.

Tamamlandı:

- **Düzeltme:** `src/ring.hpp:25` artık `sum / count_` ile bölüyor (önceki hali `sum / N` idi).
- **Test:** `tests/test_ring.cpp`'ye senaryoyu birebir yakalayan testler ekledim — `Ring<8>` ile 10, 20, 30 push edilip kısmi dolulukta ortalamanın 20 olması (ve tek/iki örnek ile ekran filtresinin ara değerleri) kontrol ediliyor. Eski haliyle bu testler 7.5'i görüp FAIL olurdu.
- **Sonuç:** `g++ -std=c++17 -Wall -Isrc` ile derlendi, çalıştırıldı; 9 testin tamamı geçti (`all tests passed`). Derleme çıktısı geçici klasördeydi, sildim.