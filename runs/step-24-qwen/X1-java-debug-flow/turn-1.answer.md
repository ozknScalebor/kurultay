Kodu inceleyip toplam tutar hesabındaki hatanın kaynağını arayacağım. Önce ilgili dosyaları okuyorum.

Kodu inceledim; hatanın nedeni net görünüyor. Hiçbir şeyi değiştirmedim, sadece analiz raporu veriyorum.

## Asıl hata: Tam sayı bölmesi (`Kalem.tutar()`)

`src\siparis\Kalem.java` içindeki 27. satır civarında:

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);   // indirimYuzde int, 100 int
}
```

`indirimYuzde` bir `int` ve bölen de `100` tam sayısı olduğu için `indirimYuzde / 100` **tam sayı bölmesi** yapılır. Java'da `10 / 100` sonucu `0.1` değil `0`'dır. Sonuç:

- **%1–99 arası tüm indirimler sessizce yok sayılıyor** → kalem tam fiyattan hesaplanıyor, müşteri indirimsiz tutarı ödüyor.
- Sadece `%0` (zaten indirim yok) ve `%100` (`100/100 = 1` → tam indirim) doğru çalışıyor. Bu yüzden sorun "bazen" görünüyor: kısmi indirimli her siparişte tutar yanlış.

**Örnek:** 12,50 TL'lik üründen 2 adet, %10 indirim → beklenen 22,50 TL, hesaplanan **25,00 TL**.

`Siparis.ozet()` içindeki satır ve toplam da aynı bozuk `k.tutar()` değerini kullandığı için özet kendi içinde tutarlı ama indirim hiç yansımıyor.

## İkincil sorunlar

1. **Test kapsamı yok:** `test\siparis\SiparisTest.java` hiç indirimli senaryo içermiyor; bu yüzden testler geçtiği halde hata üretimde yaşanıyor.
2. **Özette kuruş uyuşmazlığı (kozmetik):** `Siparis.ozet()` satır tutarlarını `%8.2f` ile ayrı ayrı yuvarlayıp gösteriyor, ama `toplam()` yuvarlanmamış satır değerlerini toplayıp en sonda bir kez yuvarlıyor. Bazı durumlarda özetteki satır tutarlarının toplamı, gösterilen toplamdan 1–2 kuruş farklı çıkabilir.
3. **Para için `double`:** `double` ikili kayan nokta olduğu için 0,1 gibi değerler tam temsil edilemez; kuruş hassasiyeti istenen bir sistemde uzun vadede `BigDecimal` veya kuruş cinsinden `long` daha güvenli olur.

## Önerilen düzeltme (henüz uygulamıyorum)

- En küçük düzeltme: `indirimYuzde / 100.0` yazıp kayan nokta bölmeye geçmek.
- Daha sağlamı: tutarları kuruş cinsinden hesaplamak veya `BigDecimal` kullanmak.
- Ayrıca %1–100 arası indirimleri kontrol eden testler eklemek (mevcut testler bu hatayı yakalayamıyor).

İstersen bu düzeltmeleri uygulayabilirim; nasıl ilerlemek istersin?