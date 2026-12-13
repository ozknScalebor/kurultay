**Plan:** Önce proje dosyalarını, sipariş özeti hesaplama kodunu ve ilgili testleri belirleyeceğim. Ardından indirimli ürünlerin fiyat/indirim adımlarını izleyerek toplamın neden bazı durumlarda yanlış çıkabileceğini tespit edeceğim. Hiçbir dosyada değişiklik yapmadan, kök nedeni ilgili dosya ve satırlarla açıklayacağım.

İlk taramada kaynak dosyaları belirledim; arama ifadesindeki desteklenmeyen sözdizimi nedeniyle kod araması çalışmadı. Bundan sonra doğrudan Java kaynaklarını ve testleri birlikte okuyarak hesaplama akışını çıkaracağım. (Dizin bir Git çalışma ağacı değil; bu yalnızca sürüm durumu sorgusunu etkiledi, incelemeyi engellemiyor.)

Kaynak akışı, indirimin `Kalem.tutar()` içinde uygulandığını ve mevcut testlerin indirimli senaryoyu hiç kapsamadığını gösteriyor. Şimdi bunu derleyip hem mevcut testleri çalıştırarak hem de değişiklik yapmadan küçük bir indirim örneğiyle ölçerek doğrulayacağım; ayrıca derlenmiş byte-code’un bölme işlemini nasıl yaptığını kontrol edeceğim.

## Kök neden

Asıl hata **indirim yüzdesinin Java’da tam sayı bölmesiyle hesaplanması**:

`D:\a\_temp\run-work\java-siparis\java-siparis\src\siparis\Kalem.java:24-27`

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);
}
```

`indirimYuzde` ve `100` değerlerinin ikisi de `int`. Bu nedenle Java önce tam sayı bölmesi yapar:

- `%1` ile `%99` arasındaki bütün indirimler için `indirimYuzde / 100` sonucu `0`
- `%100` için sonuç `1`

Dolayısıyla:

- **%0** → `1 - 0 = 1`, ücret doğru
- **%1–%99** → `1 - 0 = 1`, **indirim tamamen uygulanmıyor**
- **%100** → `1 - 1 = 0`, ücret doğru şekilde sıfırlanıyor

Bu nedenle müşteriler açısından hata “bazen” oluşuyor: hata yalnızca indirim oranına bağlı.

### Canlı doğrulama

100 TL’lik ürüne %10 indirim uyguladığımda:

```text
10% indirimli toplam: 100.0
Test         x1     100.00 TL
Toplam              100.00 TL
```

Beklenen sonuç **90,00 TL** olmalıydı. %100 indirimde ise sonuç doğru olarak `0.0` çıktı. Derlenmiş byte-code da sorunu doğruluyor: ilgili işlem `idiv`, yani tam sayı bölmesi.

## Etkilenen akış

- `D:\a\_temp\run-work\java-siparis\java-siparis\src\siparis\Kalem.java:26` — hatalı indirim hesabı
- `D:\a\_temp\run-work\java-siparis\java-siparis\src\siparis\Siparis.java:25-28` — satır tutarları toplanarak toplam üretiliyor
- `D:\a\_temp\run-work\java-siparis\java-siparis\src\siparis\Siparis.java:32-38` — müşteriye gösterilen özet aynı hatalı satır tutarlarını kullanıyor

Yani özet satırı ve toplam birbirleriyle tutarlı olabilir, fakat **ikisi de gerçek indirimli tutarı göstermiyor**.

## Mevcut testlerin durumu

Projeyi derleyip mevcut testleri çalıştırdım:

```text
ok   two pens
ok   pens and a notebook
ok   an empty order
all tests passed
```

Testler geçiyor ancak `D:\a\_temp\run-work\java-siparis\java-siparis\test\siparis\SiparisTest.java` içinde **indirimli senaryo bulunmuyor**. Yalnızca %0 indirimli siparişler test edildiği için hata yakalanamıyor.

## Düzeltme yönü

Kod değiştirmedim. En küçük ve mevcut yapıya uygun düzeltme, bölmede ondalık değer kullanmak olur:

```java
return brut * (1 - indirimYuzde / 100.0);
```

Alternatif olarak:

```java
return brut * (100 - indirimYuzde) / 100.0;
```

Daha fazla para hassasiyeti gerekiyorsa `double` yerine `BigDecimal` kullanılabilir; ancak bildirilen ana hata kesin olarak `int / int` nedeniyle oluşan tam sayı bölmesidir. Düzeltme sonrasında en az `%0`, `%1`, `%10`, `%99` ve `%100` senaryolarını içeren testler eklenmesi uygun olur.