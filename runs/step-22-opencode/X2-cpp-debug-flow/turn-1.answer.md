Nedeni buldum: `src/ring.hpp:21-26` içindeki `average()` fonksiyonu.

Hata şu satırda:

```cpp
for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
return sum / N;   // ← count_ örnek toplanmış ama N'e bölünüyor
```

Toplam `count_` kadar örnek üzerinden hesaplanıyor, ama bölme her zaman `N` (yani 8, ringin tam kapasitesi) ile yapılıyor. Ring dolmadan önce `count_ < N` olduğu için ortalama olduğundan küçük çıkıyor. Gerçek değer 100 ise:

- 1. örnekten sonra: 100 / 8 = **12,5**
- 4. örnekten sonra: 400 / 8 = **50**
- 8. örnekten sonra (ring doldu): 800 / 8 = **100** ✓

Yani ekran, ring dolana kadar değer lineer olarak gerçek değere "tırmanıyor" — açık açıklamanızla birebir uyuşuyor. Düzeltme `sum / N` yerine `sum / count_` olmalı.

İki yan not:
- `count_ == 0` durumunda 0 döndürülüyor (ring.hpp:22); ilk okumada ekranda 0 görünmesi de aynı belirtilere katkı yapar.
- Testler (`tests/test_ring.cpp`) ortalamayı yalnızca **dolu** ringde ve boş ringde kontrol ediyor; kısmen dolu ring hiç test edilmediği için bu hata yakalanmamış.