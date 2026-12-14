İlgili dosyaları okuyup inceleyeceğim; hiçbir şeyi değiştirmeden sadece analiz yapacağım.

Dosyaları okudum. Ana şüpheliyi zaten gördüm (`Kalem.tutar()` içinde bir tamsayı bölmesi sorunu var gibi). İddialı olduğum noktayı kanıtlamak için projeye dokunmadan, geçici bir klasörde küçük bir demo çalıştırıp ardından sileceğim.

Demo şüphelenileni doğruladı. Geçici klasörü temizleyip raporu yazacağım.

İnceleme bitti, projede hiçbir değişiklik yapmadım (geçici demo klasörünü kullandım ve sildim). Bulgu net:

## Ana neden: `Kalem.tutar()` içinde tamsayı bölmesi

`src\siparis\Kalem.java:26` satırında:

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);
}
```

`indirimYuzde` bir `int`, `100` de `int` sabiti olduğu için **`indirimYuzde / 100` tamsayı bölmesi** yapılır. Java'da tamsayı bölmesi küsuratı atar, yani:

- **%1 – %99 arası her indirim → `x / 100 = 0`** → çarpan `1 - 0 = 1` olur → **indirim hiç uygulanmaz**, satır tam fiyattan hesaplanır.
- Sadece **%100** indirimde `100/100 = 1` çıkar ve tutar 0,00 TL olur (tek doğru çalışan durum).

Müşteri şikayetiyle birebir örtüşüyor: indirimli ürünlerde toplam **hep olduğundan yüksek** çıkıyor. Uçtan uca kanıtı için demo çalıştırdım (2 x 12,50 TL ürün, %50 indirim):

```
[1] 2 x 12.50 TL, %50 indirim
Kalem        x2      25.00 TL
Toplam               25.00 TL   (beklenen: 12.50 TL)

[2] 1 x 12.50 TL, %99 indirim
Toplam               12.50 TL   (beklenen: ~0.13 TL)

[3] %100 indirim → 0.00 TL  (tek doğru çalışan durum)
```

Düzeltme çok küçük olacaktır (örn. `indirimYuzde / 100.0`), ama siz "hiçbir şeyi değiştirme" dediğiniz için dokunmadım.

## İkincil gözlemler

1. **Testler bu hatayı göremiyor:** `test\siparis\SiparisTest.java`'da indirim kullanan **tek bir test bile yok** (hepsi `ekle(urun, adet)` çağırıyor). Bu yüzden "tüm testler geçiyor" görünmesi yanıltıcı. Düzeltmeyle birlikte indirimli satır testleri eklenmelidir.
2. **`double` ile para tutmak (şimdilik teorik):** `Siparis.ozet()` satır tutarlarını tek tek `%.2f` ile yuvarlayıp gösterirken, `toplam()` ham (yuvarlanmamış) değerleri toplayıp en sonda bir kez yuvarlıyor. Bugün indirimler hiç işlemediği için pratik etki görülmüyor; ama ana hata düzeltildikten sonra `0,85` gibi ikili sistemde tam temsil edilemeyen çarpanlar devreye gireceği için gösterilen satır toplamları ile genel toplam arasında **1 kuruşluk** sapmalar ortaya çıkabilir. Kalıcı çözüm için para hesabının kuruş bazında `long` veya `BigDecimal` ile yapılması düşünülebilir.

**Özet:** Şikayetin nedeni kesin olarak `Kalem.java`'daki `indirimYuzde / 100` tamsayı bölmesi; %1–99 arası tüm indirimler yok sayılıyor. İsterseniz düzeltmeyi ve indirim testlerini ekleyeyim.