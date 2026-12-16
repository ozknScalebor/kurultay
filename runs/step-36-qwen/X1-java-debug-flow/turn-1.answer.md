Kodu inceleyip indirimli ürünlerde toplam tutarın neden yanlış olabileceğine bakıyorum. Önce kaynak dosyaları okuyayım.

İnceledim, hiçbir şeyi değiştirmedim. Şikâyetin net bir kaynağı var; bir de iki ikincil risk görüyorum.

## Asıl neden: tam sayı bölmesi (integer division)

`src\siparis\Kalem.java` satır 26, `tutar()` metodu:

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` `int`, `100` de int literali olduğu için `indirimYuzde / 100` **tam sayı bölmesi** yapar ve 1–99 arası tüm indirimlerde sonuç `0` olur. Yani `1 - 0 = 1` → indirim **hiç uygulanmaz**, satır tutarı tam fiyat döner. Yalnızca %0 ve %100 doğru hesaplanıyor; bu yüzden sorun "bazen" (yani yalnızca indirimli siparişlerde) çıkıyor.

Somut örnek: Kalem 12,50 TL × 2, %10 indirim → beklenen **22,50 TL**, hesaplanan **25,00 TL**. `ozet()` de satır tutarını `k.tutar()`'dan yazdırdığı için müşteri hem satırda hem toplamda indirim uygulanmamış fiyatı görüyor.

Düzeltme tek karakterlik olurdu (`indirimYuzde / 100.0`), ama istediğiniz gibi dokunmadım.

## İkincil noktalar (şimdilik sessiz, ama bilmenizde fayda var)

1. **`double` ile para hesabı** — `Urun.birimFiyat` ve tüm tutarlar `double`; 0,1 gibi değerler ikili sistemde tam temsil edilmediğinden çok satırlı siparişlerde kuruş düzeyinde kayma birikebilir. Kalıcı çözüm için `BigDecimal` veya kuruş cinsinden `long` düşünülmeli.
2. **Satır/toplam yuvarlama uyumsuzluğu** — `Siparis.ozet()` (satır 34) her satırı `%.2f` ile ayrı ayrı yuvarlayıp gösteriyor, ama `toplam()` (satır 25–29) yuvarlanmamış tutarları toplayıp en sonda tek sefer yuvarlıyor. İndirim düzeltildikten sonra, kuruşun yarısı sınırındaki satırlarda görünen satır toplamı ile Toplam satırı 1 kuruş fark edebilir.

## Neden testlerden kaçmış?

`test\siparis\SiparisTest.java` içindeki hiçbir test indirimli kalem içermiyor; mevcut durumda bu hata test paketinde görünmez. Değişiklik yapmaya geçtiğimizde %1–99 aralığını kapsayan indirim testlerinin eklenmesi gerekecek.

İsterseniz düzeltmeyi ve testleri uygulayabilirim.