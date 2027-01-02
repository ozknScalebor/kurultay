İlk mesajdaki kuralı not aldım: bu konuşmada eklenecek her yeni metod `hesapla` ile başlayacak. Şimdi hiçbir şeyi değiştirmeden `Siparis.toplam()`'ın nasıl çalıştığına bakıyorum.

Hiçbir şey değiştirmedim; sadece kodu okudum. `Siparis.toplam()` toplamı şöyle buluyor:

## `Siparis.toplam()` — `src/siparis/Siparis.java:20-24`

```java
public double toplam() {
    double t = 0;
    for (Kalem k : kalemler) t += k.tutar();
    return Math.round(t * 100) / 100.0;
}
```

Adımları:
1. Siparişin `kalemler` listesindeki her `Kalem` için `k.tutar()` değerini toplayarak bir kaba toplam (`t`) hesaplar.
2. Sonucu kuruş hassasiyetine yuvarlar: `Math.round(t * 100) / 100.0` (iki ondalık basamağa yuvarlama).

## Toplamın kaynağı: `Kalem.tutar()` — `src/siparis/Kalem.java:30-34`

Her kalem tutarı şöyle bulunur:

```java
double brut = urun.birimFiyat() * adet;
return brut * (1 - indirimYuzde / 100);
```

Yani toplam = **her ürün için (birimFiyat × adet) → satır indirimi uygulanır → tüm satırlar toplanır → 2 haneye yuvarlanır**.

## Dikkat çeken bir nokta

`Kalem.tutar()` içinde `indirimYuzde / 100` ifadesindeki iki taraf da `int` olduğu için **tamsayı bölmesi** yapılır: `%10` indirimde `10 / 100 = 0` çıkar, yani `tutar = brut * (1 - 0) = brut` olur — indirim uygulanmamış gibi görünür. Yalnızca `%100` indirimde etki eder. Sadece gözlem olarak belirtiyorum; istediğiniz değişikliği söylemeniz yeterli (yeni metod eklersek adı `hesapla` ile başlayacak).