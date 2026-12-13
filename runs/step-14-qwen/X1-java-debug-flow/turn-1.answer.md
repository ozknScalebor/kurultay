Kodu inceleyeyim — sipariş, kalem ve ürün sınıflarını okuyorum.

Kod okundu. Sorun büyük olasılıkla `Kalem.tutar()` içindeki tamsayı bölmesinde — küçük bir doğrulama yapayım: indirimli bir siparişin gerçekten ne ürettiğini, projeye dokunmadan geçici bir klasörde gösteren mini bir demo çalıştıracağım.

Demo doğruladı: %20 indirimli 2 defter 48.00 TL olmalıydı, özet 60.00 TL gösteriyor. Geçici demo dosyalarını temizleyeyim.

Nedeni bulundu: **`Kalem.tutar()` içindeki tamsayı bölmesi** (`src\siparis\Kalem.java:24`).

## Hata

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);   // indirimYuzde int olduğu için...
}
```

`indirimYuzde` bir `int`, `100` de `int` → `indirimYuzde / 100` Java'da **tamsayı bölmesi** yapar. Sonuç:

- **1–99 arası tüm indirimler → `0`** olur, yani `(1 - 0) = 1` ve **indirim tamamen yok sayılır**; müşteriye indirimli ürünün *tam fiyatı* yansır.
- Yalnızca `%100` indirimde `100 / 100 = 1` olduğundan tutar `0` çıkar (o da doğru sonuçtur, tesadüfen).

Bu, "özellikle indirimli ürünlerde yanlış" şikayetini birebir açıklıyor: indirimsiz siparişler hep doğru, indirimli olanlar (0/100 hariç) hep fazla gösteriliyor.

## Doğrulama

Projeye dokunmadan geçici bir demo çalıştırdım: 30.00 TL'lik defterden 2 adet, **%20 indirim** → beklenen **48.00 TL**, sistem ürettiği özet:

```
Defter       x2      60.00 TL
Toplam               60.00 TL
```

## Neden testlere yakalanmamış?

`test\siparis\SiparisTest.java` hiçbir **indirimli** senaryo içermiyor; mevcut üç test (indirimsiz toplam, boş sipariş) bu hatayı görünmez kılıyor.

## İkincil not (daha küçük risk)

Para için `double` kullanımı (`Urun.birimFiyat`, `Siparis.toplam`) kuruş hassasiyetinde birikimli yuvarlama hataları da üretebilir; ancak müşteri şikayetini açıklayan asıl neden bu değil, tamsayı bölmesi. Kalıcı çözüm düşünülürse `BigDecimal` veya kuruş bazında `long` değerlendirilebilir.

Hiçbir kod değişikliği yapmadım. İstersen düzeltmeyi (ör. `indirimYuzde / 100.0`) ve indirimli senaryolar için test eklemeyi ayrı bir adımda yapabilirim.