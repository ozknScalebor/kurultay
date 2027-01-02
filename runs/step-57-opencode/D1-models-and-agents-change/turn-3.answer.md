`Kalem.java`'yı okuyup mevcut stile uygun eklemeyi yapacağım; metodun adı kurala uygun şekilde `hesapla` ile başlayacak.

`Kalem.java`'ya indirim tutarını dönen metodu ekliyorum. Adı kurala uygun olarak `hesapla` ile başlıyor; tanımını birebir karşılaması için "indirimsiz tutar − indirimli tutar" farkını hesaplatıyorum.

Derleyip mevcut testleri çalıştırıyorum:

Tamamdır. `Kalem` sınıfına metodu ekledim (`src/siparis/Kalem.java`), adı kuralınıza uygun şekilde `hesapla` ile başlıyor:

```java
/** The discount amount of the line in lira: the non-discounted amount minus the discounted amount. */
public double hesaplaIndirimTutari() {
    double brut = urun.birimFiyat() * adet;
    return brut - tutar();
}
```

- İstediğiniz tanımı birebir uyguluyor: **indirimsiz tutar (birimFiyat × adet) − indirimli tutar (`tutar()`)**, TL cinsinden.
- `tutar()` ile aynı hesabı kullandığı için ikisi her zaman tutarlı: `tutar() + hesaplaIndirimTutari()` daima indirimsiz tutara eşit. İndirim 0 ise `0.0` döner.
- Mevcut sınıf stilinde: tek satırlık İngilizce Javadoc, `tutar()`'daki `brut` değişkeni aynı adla.
- Derleme temiz, mevcut testlerin tümü geçti (`all tests passed`).