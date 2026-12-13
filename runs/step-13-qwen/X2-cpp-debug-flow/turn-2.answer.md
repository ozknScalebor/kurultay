Evet, birebir açıklıyor. Kodun şu anki davranışıyla hesaplayalım — `sum / N` yani toplamı her zaman 8'e bölüyor:

| Gelen örnekler | Sum | Ekranda görülen (`sum / 8`) | Beklenen (`sum / count_`) |
|---|---|---|---|
| 10 | 10 | 1.25 | 10 |
| 10, 20 | 30 | 3.75 | 15 |
| 10, 20, 30 | 60 | **7.5** | **20** |

Üçüncü ölçümden sonra `(10 + 20 + 30) / 8 = 7.5` — gördüğün değer tam olarak bu. Doğru ortalama `60 / 3 = 20` olurdu; yani kod örnek sayısı 3'e değil, kapasite 8'e bölüyor.

"8 ölçümden sonra doğru" olması da teşhisi doğruluyor: 8. örnek geldiğinde `count_ == N` olduğu için `sum / 8` ile `sum / count_` aynı sonucu verir, o noktadan sonra her şey normal görünür. Açılıştan sonraki ilk 8 ölçülük pencerede ekran systematically düşük kalıyor (3. ölçüde gerçek değerin 8/3'ü ≈ %37.5'i).

Hâlâ hiçbir şey değiştirmedim. İstersen düzeltmeyi (`sum / count_`) ve yarım dolu halkayı kontrol eden bir testi birlikte yapabiliriz.