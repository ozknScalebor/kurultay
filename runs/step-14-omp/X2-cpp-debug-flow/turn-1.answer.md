Nedeni bulundu: `src/ring.hpp` içindeki `average()` boş dökülmüş (warm-up) durumda yanlış bölen kullanıyor.

```cpp
double average() const {
    if (count_ == 0) return 0.0;
    double sum = 0.0;
    for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
    return sum / N;   // <-- bölen capacity (8), örnek sayısı (count_) değil
}
```

**Mekanizma:**

- Toplam, dolu olan `count_` örnek üzerinden toplanıyor ama `N`'ye (kapasite, cihazda `Filter` içinde `Ring<8>` → 8) bölünüyor.
- Açılış sonrası ring boş; her yeni örnek geldiğinde `count_` 1'den 8'e doğru artıyor. Bu sırada gösterilen değer `gerçek ortalama × count_/8`.
  - 1. örnek: değerin **1/8**'i (8 kat düşük)
  - 4. örnek: yarısı
  - 7. örnek: 7/8'i
- 8. örnek geldiğinde `count_ == N` olduğundan çarpanson 1 olur ve değer doğruya "oturur" — ekranda gözlenen "ilk birkaç saniye düşük, sonra kendiliğinden düzeliyor" davranışının tam karşılığı bu. Süre, örnekleme hızına bağlı; 8 örneğe kadar geçen süre.

**Neden testler yakalamadı:** `tests/test_ring.cpp` yalnızca tam dolu ring'i (burada `count_ == N` olduğundan bölen farkı görünmez) ve boş ring'i (0 döner) test ediyor; kısmi dolu durum hiç kapsanmamış.

**Önerilen düzeltme** (henüz dokunmadım): `return sum / count_;` — `average()`'ın kendi yorumu ("kept samples"ın ortalaması) ve `filter.hpp`'daki davranış zaten bu; ilk örnekle birlikte anlamlı değer gösterilir. Şu an hiçbir dosyada değişiklik yapılmadı; istersen düzeltip kısmi-dolu durumu test edecek bir vaka ekleyebilirim.