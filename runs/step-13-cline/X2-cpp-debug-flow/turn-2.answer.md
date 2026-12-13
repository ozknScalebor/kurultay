Bulduğum neden bu gözlemi birebir açıklıyor. Aritmetiği gösterip, repoya dokunmadan `%TEMP%` içinde küçük bir kontrolle de canlı doğrulayayım:

Evet, birebir açıklıyor. Ek bilgiyle rakamlar tam olarak örtüşüyor.

## Aritmetik

`average()` toplamı doğru örnekler üzerinden (`count_` adet) hesaplıyor ama **8'e (kapasite `N`)** bölüyor. 10, 20, 30 geldikçe:

| Gelen örnek | Ringdeki örnekler | Toplam | Ekranda görülen (`toplam / 8`) | Doğru olması gereken (`toplam / count_`) |
|---|---|---|---|---|
| 10 | 1 adet | 10 | 10/8 = **1.25** | 10.0 |
| 20 | 2 adet | 30 | 30/8 = **3.75** | 15.0 |
| 30 | 3 adet | 60 | 60/8 = **7.50** | 20.0 ✓ |

Üçüncü örnekte tam olarak **7.5** görüyorsun — senin beklediğin 20 (60/3), kodun ürettiği 60/8 = 7.5. Rakam birebir uyuşuyor; bu nedenle teşhis doğrulanmış oldu.

"8 ölçümden sonra değerler doğru" kısmı da aynı nedenle açıklanıyor: ring 8 örnekle dolduğunda `count_ == N` olduğu için `toplam / 8` tam olarak "son 8 örneğin ortalaması"na eşit oluyor; yani hata yalnızca ilk 8 örnekte var ve kendini düzeltiyor.

## Canlı doğrulama

Repoya dokunmadan (`%TEMP%` içinde derleyerek) aynı diziyi `Filter`'a besledim, çıktı:

```
gelen ornek:  10.0 -> ekranda gorunen:  1.25
gelen ornek:  20.0 -> ekranda gorunen:  3.75
gelen ornek:  30.0 -> ekranda gorunen:  7.50
```

Cihazdaki gözlemle aynı sonucu üretiyor.

## Özet

- Neden: `src\ring.hpp` içindeki `average()` satır 25'te `sum / N` yapıyor; kısmen dolu ringde `sum / count_` olmalı.
- Senin verdiğin 10/20/30 → 7.5 vakası bu formülün ürettiği tam değer.
- Hâlâ hiçbir şeyi değiştirmedim. İstersen tek satırlık düzeltmeyi (`return sum / count_;`) ve "yarım dolu ring" testini ekleyip mevcut test paketiyle doğrulayayım — söylemen yeterli.