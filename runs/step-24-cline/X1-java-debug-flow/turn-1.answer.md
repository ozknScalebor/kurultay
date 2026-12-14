Kodu inceleyip sorunun kaynağını araştıracağım. Önce projenin yapısına bakayım.

Dört Java dosyası var, hepsini birlikte okuyorum.

Dört dosyayı da inceledim. Şimdi mevcut build/test komutlarını çalıştırıp durumu doğrulayacağım ve hatanın etkisini göstermek için küçük bir deneme programı çalıştıracağım (bunu projenin **dışında**, geçici klasörde tutacağım; projede hiçbir değişiklik yapmayacağım).

Derleme ve mevcut testler geçiyor — dikkat ederseniz testlerde hiç indirimli kalem yok; bu yüzden hata fark edilmemiş. Şimdi hatayı canlı göstermek için geçici klasörde küçük bir demo çalıştırıyorum (proje klasörüne dokunmuyorum):

Demo derlenmemiş — onu önce `javac` ile derleyip öyle çalıştırayım:

Hata canlı olarak doğrulandı. Son olarak projede hiçbir şeyin değişmediğini teyit edeyim:

İnceleme tamam — projede hiçbir değişiklik yapmadım (yalnızca okudum, derledim ve geçici klasörde bir demo çalıştırdım). İşte bulgularım:

## Sorunun nedeni

Hata `src\siparis\Kalem.java` dosyasının 26. satırında:

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);   // <-- sorun burada
}
```

`indirimYuzde` bir `int`, `100` de `int` bir sabit. Bu yüzden `indirimYuzde / 100` işlemi **tam sayı bölmesi (integer division)** oluyor ve küsuratı aşağıya yuvarlıyor:

| indirimYuzde | `indirimYuzde / 100` | Sonuç |
|---|---|---|
| 1–99 | **0** | indirim tamamen yok sayılıyor, tam fiyat alınıyor |
| 100 | 1 | toplam 0 TL (yanlışlıkla doğru) |

Yani %1 ile %99 arasındaki **her indirim sessizce uygulanmıyor**; müşteri indirimli ürünlerin tam fiyatını ödüyor ve özet toplamı beklentiden yüksek çıkıyor. Bu, müşteri şikâyetinin ("indirimli ürünlerde toplam yanlış") tam açıklaması. Satır bazındaki `tutar()` da aynı hatadan etkilendiği için özetin satır satırlarındaki tutarlar da indirimsiz görünüyor.

## Canlı doğrulama

Mevcut derleme ve testler geçiyor (`all tests passed`) — çünkü `SiparisTest`'te **hiç indirimli kalem testi yok**; bu yüzden hata fark edilmemiş. Geçici bir demo programıyla hatayı doğruladım (100 TL'lik ürün):

```
%25 indirim -> beklenen 75.00, gelen: 100.0
%50 indirim -> beklenen 50.00, gelen: 100.0
%99 indirim -> beklenen  1.00, gelen: 100.0
%100 indirim -> beklenen  0.00, gelen: 0.0
--- Özet (2x Defter, %25 indirim; beklenen 150.00) ---
Defter       x2     200.00 TL
Toplam              200.00 TL
```

## Çözüm önerisi (henüz uygulamadım)

Tek karakterlik düzeltme yeterli: `indirimYuzde / 100` yerine `indirimYuzde / 100.0` yazmak (böleni `double` yapıp işlemi ondalıklı hale getirmek). İsterseniz ayrıca:

1. İndirimli kalemler için test ekleyebiliriz (örn. %25 ve %50 durumları) — böylece regresyon bir daha yakalanamaz.
2. İkincil bir gözlem: Kodda para `double` ile tutuluyor (`Urun`, `Kalem`, `Siparis`). Bu hatanın nedeni değil, ama `Math.round(t * 100) / 100.0` ile `%.2f` formatlaması arasında uç durumlarda kuruş farkları oluşabilir; uzun vadede `BigDecimal` veya kuruş bazlı `long` daha güvenli olur.

Söylemeniz yeterli, düzeltmeyi ve testi ben uygulayabilirim.