Kodda sorunun kaynağını buldum. Kanıtlamak için projeye dokunmadan (derleme çıktısını `/tmp/opencode`'a alarak) hızlı bir kontrol yapayım:

Sorunu buldum ve doğruladım. Hiçbir şeyi değiştirmedim; proje olduğu gibi kaldı.

## Neden: `Kalem.tutar()` içinde tam sayı bölmesi

`src/siparis/Kalem.java` dosyasının 26. satırı:

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);
}
```

`indirimYuzde` bir `int` ve bölen de `int` (100) olduğu için `indirimYuzde / 100` **tam sayı bölmesi** yapar ve sonucu sıfıra doğru keser. Yani:

- `25 / 100` → `0` (beklenen `0.25`)
- `50 / 100` → `0`
- yalnızca `100 / 100` → `1`

Bunun sonucu `(1 - indirimYuzde / 100)` ifadesi 0–99 arası **her indirimde 1** olur; yani indirim tamamen yok sayılır ve müşteriye tam fiyat yansır. Çalıştırdığım kontrol de bunu gösterdi:

| İndirim | `tutar()` döndürüyor | Beklenen |
|---|---|---|
| %0 | 50.00 | 50.00 ✓ |
| %25 | **50.00** | 37.50 ✗ |
| %50 | **50.00** | 25.00 ✗ |
| %100 | 0.00 | 0.00 ✓ |

Müşteri şikâyetiyle tam örtüşüyor: indirimsiz siparişler doğru, indirimli olanlar (0 ve 100 hariç) hep yanlış — ve özet ekranda gösterilen `Toplam` (`Siparis.toplam()` ve `Siparis.ozet()`) zaten bu hatalı `tutar()` değerlerini topladığı için yanlış çıkıyor.

Bunu mevcut testler yakalamıyor çünkü `test/siparis/SiparisTest.java`'da indirim içeren hiçbir senaryo yok; testler hep `ekle(urun, adet)` ile indirim 0 kabul ediliyor.

## Not: Düzeltme istendiğinde ne yapılacak

Tek karakterlik tipik düzeltme, böleni ondalıklı yazmak: `indirimYuzde / 100.0`. Bunun yanında mantıklı ek adımlar (isterseniz yaparım):

1. `SiparisTest`'e indirimli satır/sipariş testleri eklemek (%25 gibi bir vaka artık FAIL olur, düzeltme sonrası geçer).
2. (Daha geniş konu) Para için `double` kullanımı uzun vadede hassasiyet riski taşır; kuruş hassasiyeti garanti isteniyorsa `BigDecimal` düşünebilirsiniz — ama bu ayrı, kapsamlı bir değişiklik ve mevcut şikâyetin nedeni değil.

İsterseniz düzeltmeyi şimdi uygulayayım.