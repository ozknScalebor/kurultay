Küçük bir kod tabanı; tüm dosyaları doğrudan okuyorum.

Kod gayet küçük ve okunabilir durumda; sorunu şimdiden görüyorum ama iddiayı kanıtlamak için önce mevcut testleri çalıştırıp sonra küçük bir teşhis programıyla (proje dışında, geçici klasörde) doğrulayacağım.

Mevcut testler geçiyor (çünkü indirim senaryosunu hiç test etmiyorlar). Şimdi teşhis programını çalıştırıyorum:

Bulundu ve doğrulandı. Teşhis için kullandığım geçici dosyaları temizleyeyim (projede hiçbir şeyi değiştirmedim):

## Sorunun nedeni bulundu: `Kalem.tutar()` içinde tam sayı bölmesi (integer division)

**Hatalı satır — `src/siparis/Kalem.java`:**

```java
/** The amount of the line after its discount, in lira. */
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);   // ← sorun burada
}
```

### Neden yanlış hesaplıyor?

`indirimYuzde` bir `int`, `100` de `int` bir sabit. Java'da iki tam sayının bölümü **tam sayı bölmesi**dir ve sonucun kesiri atılır:

- `%1` → `1 / 100 = 0`
- `%10` → `10 / 100 = 0`
- `%50` → `50 / 100 = 0`
- `%99` → `99 / 100 = 0`
- `%100` → `100 / 100 = 1` (tek "doğru çalışan" değer, çünkü sonuç zaten 0 TL)

Yani `(1 - indirimYuzde / 100)` ifadesi %1–%99 arasındaki **tüm** indirimlerde `1` oluyor ve **indirim tamamen yok sayılıp müşteriye tam fiyat yansıyor**. İndirimli siparişlerin toplamı bu yüzden beklenenden yüksek görünüyor.

### Teşhis programıyla doğruladım (100 TL'lik ürün, 1 adet)

| İndirim | Beklenen | Kodun ürettiği |
|---|---|---|
| %0 | 100,00 TL | 100,00 TL ✓ |
| %10 | 90,00 TL | 100,00 TL ✗ |
| %25 | 75,00 TL | 100,00 TL ✗ |
| %50 | 50,00 TL | 100,00 TL ✗ |
| %99 | 1,00 TL | 100,00 TL ✗ |
| %100 | 0,00 TL | 0,00 TL ✓ |

### Neden "bazen" ve neden testler yakalamıyor?

- **"Bazen" olmasının sebebi:** İndirimsiz kalemler ve %100 indirimli kalemler doğru hesaplanıyor; yalnızca %1–%99 arası indirimli satırlar yanlış. İndirimsiz siparişlerde sorun görünmüyor.
- **Mevcut testler geçiyor:** `SiparisTest`'te indirim içeren hiçbir test durumu yok (sadece indirimsiz senaryolar var), o yüzden bu hata build'e sızmış.
- `Siparis.toplam()` içindeki `Math.round(t * 100) / 100.0` yuvarlama mantığı sorunsuz; hata kalemin tutarında, siparişin toplamında değil. `toplam()` yanlış satır tutarlarını topladığı için toplam da yanlış çıkıyor.

### Önerilen çözüm (henüz uygulamadım)

Bölmenin ondalıklı olması yeterli: `indirimYuzde / 100.0`. İsterseniz birlikte düzeltelim ve %10, %25, %50 gibi indirimleri kapsayan testleri de `SiparisTest`'e ekleyelim — söylemeniz yeterli.