Evet, tam olarak açıklıyor — verdiğin sayılarla birebir doğrulanıyor.

## Hesap: 10, 20, 30 geldikten sonra

`Ring<8>` içinde (henüz 3 örnek var, `count_ = 3`):

```
sum   = 10 + 20 + 30 = 60
bölen = N = 8        (hatalı satır: sum / N)
ekran = 60 / 8 = 7.5
```

Doğru olması gereken ise `sum / count_ = 60 / 3 = 20` — beklediğin değer.

Yani gördüğün 7.5, hatanın **tam** beklenen çıktısı: toplama doğru yapılıyor, ama bölen olarak gerçek örnek sayısı yerine tampon kapasitesi (8) kullanılıyor. 3 örnek gelmişken sonuç, gerçek değerin 3/8'i kadar düşük çıkıyor.

"Sekiz ölçüm dolduktan sonra değerler doğru" kısmı da uyuyor: tampon dolduğunda `count_ = N = 8` olduğu için `sum / N` ile `sum / count_` aynı sonuca dönüşüyor ve hata kendini gizliyor.

Bir de bunun `data_{}` ile ilgisi yok: boş slotlar sıfırla başlatıldığı için toplama kaçmıyorlar; sorun saf matematiksel — toplam doğru, bölen yanlış. (Bunu söylüyorum çünkü "başlangıçta sıfırlar ortalamayı düşürür" ilk akla gelen hipotez; senin 7.5 verin o hipotezi eliyor: sıfırlar toplansaydı sonuç yine 7.5 olurdu ama farklı örnek sayılarında farklı bozulma deseni olurdu — asıl ayırt edici kanıt, 3 örnekle tam 60/8 çıkması.)

Değişiklik yapmadım. Onaylarsan düzeltme `src/ring.hpp` içinde tek satır: `return sum / count_;` — ve istersen kısmen dolu halkayı da test eden bir vaka ekleyerek (`10, 20, 30 → 20` gibi) testlere koyarım; mevcut testler bu durumu hiç kontrol etmediği için hata şimdiye kadar yakalanmamış.