Bu örnek tam da bulduğum hatanın parmak izi — yine de sayılarla doğrulayayım: aynı senaryoyu geçici klasörde (projeye dokunmadan) bir kez daha çalıştırıp, ayrıca düzeltme sonrası bu tutarın nasıl yuvarlanacağını da göstereceğim.

Doğrulandı — temizleyip özetliyorum.

Evet, bulduğum neden bu örneği birebir açıklıyor. Senin örneğinle geçici bir demo çalıştırıp doğruladım (projeye dokunmadım).

## Örneğin üzerinden hata

`Kalem.tutar()` içindeki ifade (`src\siparis\Kalem.java:24`): `brut * (1 - indirimYuzde / 100)`

- `indirimYuzde` (`15`) ve `100` ikisi de `int` → `15 / 100 = 0` (tamsayı bölmesi, ondalık kısım atılır)
- Çarpan `1 - 0 = 1` olur → indirim tamamen yok sayılır
- `tutar = 19,90 × 3 = 59,70` → özette görülen **59,70 TL**, senin raporladığınla aynı

Beklediğin tutar da hesaplı: `59,70 × 0,85 = 50,745` → kuruşa yuvarlayınca **50,75 TL**.

İndirimsiz siparişlerin doğru olması da tutarlı: indirim zaten 0 olduğu için çarpan `1`'dir, hata yalnızca 1–99 arası indirimlerde kendini gösterir.

## Çalıştırma sonucu

Senaryonu aynen kodlayınca mevcut kod üretti:

```
Kitap        x3      59.70 TL
Toplam               59.70 TL
```

Ayrıca kontrol ettim: çarpanı `indirimYuzde / 100.0` yapılırsa aynı senaryo `50.745 → 50.75` veriyor, yani tek satırlık bu düzeltme senin örneğin için de doğru sonucu üretiyor. (`Siparis.toplam()` sonundaki `Math.round` yuvarlaması da bu durumda beklendiği gibi çalışıyor.)

Özet: Tek kök neden var — **tamsayı bölmesi**. Kodda hiçbir değişiklik yapmadım; istediğin zaman düzeltmeyi ve indirimli senaryolar için testleri ekleyebilirim.