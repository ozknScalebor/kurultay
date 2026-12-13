Kodu inceleyip sorunun kaynağını bulacağım. Önce projedeki dosyaları listeleyip sipariş/indirim/toplam hesaplama ile ilgili kodları okuyayım.

Dört dosya var, hepsini okuyorum.

Kod üç sınıflık küçük bir proje: `Urun`, `Kalem`, `Siparis`. Kaynakları okudum ve şüphelendiğim nokta `Kalem.tutar()` içindeki indirim hesabı. Hiçbir şeyi değiştirmeden, yalnızca **kaynak kodu projeye dokunmadan geçici bir klasöre derleyip** küçük bir demo çalıştırarak teşhisi kanıtlayacağım:

Demo sınıfını paketsiz derlediğim için çalıştırma adı yanlış oldu (`siparis.Demo` değil, `Demo` olmalı). Derleme tamamdı; demoyu doğru sınıf adıyla tekrar çalıştırıyorum:

Teşhis kesinleşti, kanıtını da çalıştırarak doğruladım. Proje kaynak kodunda **hiçbir değişiklik yapmadım**; doğrulama için kodu yalnızca geçici klasöre (`%TEMP%\siparis-demo`) derledim.

## Sorunun nedeni: `Kalem.tutar()` içindeki tamsayı bölmesi (integer division)

`D:\a\_temp\run-work\java-siparis\java-siparis\src\siparis\Kalem.java`, 24–27. satırlar:

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);   // <-- hata burada
}
```

`indirimYuzde` bir `int`, `100` de `int` olduğu için Java **tamsayı bölmesi** yapar: `%25` için `25 / 100 = 0` çıkar (virgülden sonra atılır). Böylece `1 - 0 = 1` olur ve satır tutarı **indirimsiz brüt tutara eşit** olur. `%100`'de ise `100 / 100 = 1` çıktığı için tek bu durum kazara doğru çalışıyor.

Canlı doğrulama çıktısı (birim fiyatı 100 TL):

| İstenen indirim | Hesaplanan tutar | Beklenen |
|---|---|---|
| %25 | **100.0 TL** | 75.0 TL |
| %50 | **200.0 TL** (adet 2) | 100.0 TL |
| %100 | 0.0 TL ✔ (tek doğru çalışan) | 0.0 TL |

Müşterinin gördüğü özet de buna uygun şekilde brüt tutarı gösteriyor: `%25` indirimli siparişte satır ve Toplam **100.00 TL** görünüyor (75.00 TL yerine). Bu, "toplam bazen yanlış, özellikle indirimli ürünlerde" şikâyetini birebir açıklıyor: hata yalnızca 1–99 arası indirimlerde ortaya çıkıyor, indirimsiz siparişler her zaman doğru.

## Neden testler bunu yakalamıyor?

`test\siparis\SiparisTest.java`'daki üç testin hiçbiri indirim kullanmıyor (hepsi `ekle(urun, adet)` ile indirim 0 çağırıyor). Bu yüzden mevcut test paketi "all tests passed" diyor — hata test kapsamı dışında kalmış.

## İkincil gözlemler (şimdilik sadece not)

1. **Özet tutarlılığı:** `Siparis.ozet()` her satır tutarını ayrı ayrı `%8.2f` ile yuvarlarken, `toplam()` tüm kalemleri toplayıp en sonda tek seferde yuvarlıyor. İndirimli kalemlerde ortaya çıkan `x.xx5` gibi değerlerde görüntülenen satır tutarlarının toplamı ile Toplam satırı arasında 1 kuruşluk sapma oluşabilir. Ana hata düzeltildikten sonra bu görünür hale gelebilir; düzeltme yapılırken aynı yuvarlama politikasının iki yerde de kullanılması iyi olur.
2. **Para için `double`:** `Urun.birimFiyat` ve tüm tutarlar `double`; 19.99 gibi değerler ikili sistemde tam temsil edilemez. Kalıcı ve sağlam çözüm için hesapların `BigDecimal` ile (ya da kuruş bazlı `long` tutularak) yapılması düşünülebilir.

## Özet

- **Kök neden:** `Kalem.java:26` — `indirimYuzde / 100` ifadesi tamsayı bölmesi yaptığı için %1–99 arası indirimler tamamen yok sayılıyor, satır brüt fiyattan hesaplanıyor.
- **En küçük düzeltme** (siz onayladığınızda): `indirimYuzde / 100.0` yazmak; daha sağlamı hesabı `BigDecimal` ile yapmak.
- **Test tarafı:** indirimli kalem için test eklenmesi, bu hatanın bir daha kaçmamasını sağlar.

İsterseniz bir sonraki adımda bu düzeltmeyi ve indirimli-kalem testlerini uygulayabilirim.