Kodu inceleyip toplam tutar hesabındaki hatanın olası nedenini arayacağım. Önce ilgili dosyaları okuyorum.

Dosyaları okudum; ilk bakışta `Kalem.tutar()` içinde klasik bir Java tuzağı görüyorum. Idiayı doğrulamak için küçük bir geçici kontrol çalıştıracağım (proje dosyalarını değiştirmeden).

JDK mevcut. Şimdi hatayı göstermek için geçici bir kontrol sınıfı derleyip çalıştırıyorum — bunu bitince sileceğim, projede hiçbir şey bırakmayacağım.

Hata doğrulandı. Şimdi mevcut testleri de çalıştırıp (neden yakalanmadığını gösterecek) ardından tüm geçici dosyaları temizleyeceğim.

Nedeni bulundu; hiçbir şey değiştirmedim, proje olduğu gibi duruyor. İşte bulgular:

## Asıl neden: `Kalem.tutar()` içinde tam sayı bölmesi

`src\siparis\Kalem.java` içindeki `tutar()` metodu:

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);
}
```

`indirimYuzde` bir `int`. Java'da `int / int` **tam sayı bölmesi**dir ve sonuç sıfıra yuvarlanır. Yani `indirimYuzde / 100` ifadesi %1–%99 arasındaki **her indirimde 0** verir. Sonuç: `1 - 0 = 1` → indirim hiç uygulanmaz, satır tam fiyat üzerinden hesaplanır. Yalnızca `%100` indirim doğru çalışır (`100/100 = 1` → tutar 0). Bu, "toplam bazen yanlış, özellikle indirimli ürünlerde" şikâyetiyle birebir örtüşüyor: kısmi indirimli her siparişte toplam, tam fiyat olduğundan fazla çıkar.

Geçici bir kontrol programıyla doğruladım (dosyaları temizledim):

| Senaryo | Beklenen | Kodun verdiği |
|---|---|---|
| 30.00 TL ürün, %50 indirim | 15.00 TL | **30.00 TL** |
| 2 × 12.50 TL, %10 indirim | 22.50 TL | **25.00 TL** |
| 45.00 TL ürün, %100 indirim | 0.00 TL | 0.00 TL ✓ |

Çözüm `indirimYuzde / 100.0` (veya `brut * (100 - indirimYuzde) / 100.0`) olacak şekilde ondalıklı bölme kullanmak; ama istediğiniz gibi henüz dokunmadım.

## Neden testlerden kaçmış

`test\siparis\SiparisTest.java` indirim içeren hiçbir senaryoyu test etmiyor — sadece indirimsiz siparişleri kontrol ediyor. Testleri çalıştırdım: `all tests passed` diyor, oysa hata duruyor. İndirimli satırlar için test yokluğu, hatanın üretimde kalmasının sebebi.

## İkincil bir not

`Siparis.toplam()` her satırı değil yalnızca genel toplamı `Math.round(t * 100) / 100.0` ile yuvarlıyor. Asıl hata bu olmasa da, `double` ile para tutmak + satırların gösterim değerleriyle toplamın yuvarlaması uyuşmayabildiği için kuruş bazında ek tutarsızlıklar da oluşabilir. Bu, asıl düzeltmeden sonra istenirse ayrıca ele alınabilir.

İsterseniz bir sonraki adımda `tutar()` düzeltmesini ve indirimli senaryoları kapsayan testleri ekleyebilirim.