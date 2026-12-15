Nedenini buldum — kodda değişiklik yapmadım.

Sorun `src/ring.hpp:25`'te, `Ring::average()` içinde:

```cpp
for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
return sum / N;   // <-- hata burada
```

Toplam yalnızca `count_` adet örnek üzerinden alınıyor (ring dolmadan önce `count_ < 8`), ama bölen sabit kapasite `N` (yani 8).

- Açılıştan hemen sonra, örneğin tek örnek geldiğinde: `average = örnek / 8`. Ekranda değer normalin sekizde biri gibi görünür.
- Her yeni örnek geldiğinde oran kademeli olarak düzelir; 8. örnekten sonra ring dolu olur, `count_ == N` olduğundan bölme artık doğru hale gelir ve ekran kendiliğinden düzelir. Bu, gördüğünüz "ilk birkaç saniye düşük, sonra normale dönme" davranışını tam açıklıyor.

Düzeltme (henüz uygulamadım): `return sum / N;` yerine `return sum / count_;` — böylece `count_ == 0` kontrolü de korunduğu sürece dolmadan önceki ortalamalar doğru olur. İsterseniz uygulayayım.