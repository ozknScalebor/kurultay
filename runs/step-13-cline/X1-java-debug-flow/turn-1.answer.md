Projeyi inceleyip sipariş toplamı hesaplamasıyla ilgili kodu bulacağım. Önce dosya yapısına bakayım.

Aradığım yeri buldum gibi: `Kalem.tutar()` içindeki indirim hesabı. Tüm dosyaları tam olarak okuyup doğrulayayım.

Kodun tamamını okudum. Şüphem `Kalem.tutar()` içindeki indirim hesabında. Sebebi doğrulamak için mevcut testleri çalıştırıp, projeye hiçbir dosya eklemeden (geçici klasörde küçük bir demo ile) hatayı canlı olarak göstereceğim.

Hatanın nedenini buldum ve canlı olarak doğruladım. Projede hiçbir değişiklik yapmadım.

## Kök neden: `Kalem.tutar()` içindeki tam sayı bölmesi (integer division)

**`D:\a\_temp\run-work\java-siparis\java-siparis\src\siparis\Kalem.java`, satır 24–27:**

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);   // <-- sorun burada
}
```

`indirimYuzde` alanı `int` olarak tanımlı. Java'da `int / int` işleminin sonucu da `int` olur (ondalık kısım atılır). Yani `indirimYuzde / 100` ifadesi:

- indirim **%1–%99** arasındaysa → `x / 100 = 0` çıkar → `1 - 0 = 1` → **indirim hiç uygulanmaz, müşteri tam fiyat öder** (toplam olduğundan yüksek çıkar)
- indirim tam **%100**'se → `100 / 100 = 1` → toplam 0 TL olur (bu tek "doğru çalışan" durum)
- indirim **%0**'sa → zaten etkisiz, doğru hesaplanır

Bu yüzden müşterilerin "bazen yanlış" demesi çok anlamlı: **indirimsiz siparişler her zaman doğru**, kısmi indirimli siparişler ise her zaman yüksek görünüyor. Sorun yalnızca indirimli kalemlerde yaşandığı için şikâyetler de "özellikle indirimli ürünlerde" şeklinde geliyor.

## Kanıt (mevcut kodla, hiçbir şey değiştirmeden çalıştırdım)

Projenin kendi testleri geçiyor (`all tests passed`) — çünkü testlerde hiç indirimli kalem yok. Geçici klasörde yazdığım küçük bir demo ile:

| Senaryo | Beklenen | `toplam()` sonucu |
|---|---|---|
| 100 TL × 2 adet, **%25 indirim** | 150,00 TL | **200,00 TL** ❌ |
| 100 TL × 2 adet, **%100 indirim** | 0,00 TL | 0,00 TL ✓ |
| 100 TL × 2 adet, indirim yok | 200,00 TL | 200,00 TL ✓ |

## İlgili notlar (aynı inceleme sırasında fark ettim)

1. **Tutar/kuruş tutarsızlığı riski:** `Siparis.ozet()` her kalem tutarını `%.2f` ile **gösterimde** yuvarlarken, `Siparis.toplam()` yuvarlanmamış kalem değerlerini toplayıp en sonda bir kez yuvarlıyor. Ana hata düzeltildikten sonra bile, bazı senaryolarda özet satırlarının toplamı ile "Toplam" satırı 1 kuruş farklı görünebilir (örn. 19,99 TL × 3 + %5 indirim → satır 56,97 görünür ama toplam hesabına 56,9715 girer). Bu tutarlılığın da düşünülmekte fayda var.
2. **Test açığı:** `SiparisTest` hiçbir indirimli senaryo içermiyor; hata bu yüzden fark edilmedi. Düzeltirken mutlaka indirimli test eklenmeli.
3. **`double` ile para:** Kısa vadede `Math.round(...)` yeterli olsa da, para hesapları için `BigDecimal` daha güvenli olur (opsiyonel iyileştirme).

## Önerilen düzeltme (henüz uygulamadım)

En küçük düzeltme tek karakterlik bir değişiklik: `indirimYuzde / 100` → `indirimYuzde / 100.0`. İsterseniz bunu uygulayıp indirimli senaryolar için testler ekleyerek doğrulayabilirim — sen onayladığında başlayayım.