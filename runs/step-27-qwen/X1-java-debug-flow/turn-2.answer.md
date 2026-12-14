Evet, bu örnek benim bulduğum nedenle birebir açıklanıyor; yine de sayıları uca kadar doğrulamak için ikinci bir minik demo çalıştıracağım (proje klasörüne dokunmadan, sonunda sileceğim). Bu sefer ayrıca "düzeltme yapıldığında bu senaryo tam olarak kaç TL üretir"i de göstereceğim.

Demo her iki sayıyı da doğruladı. Geçici klasörü temizliyor ve hafızadaki teşhis notuna bu somut vakayı ekliyorum.

**Evet, bulduğum neden bu vakayı kuruşu kuruşuna açıklıyor.** Kitap örneğiyle doğruladım (geçici demo ile, proje değişmedi):

**Özette çıkan 59,70 TL — bugün ki hatalı kodun ürettiği sayının aynısı:**

```java
indirimYuzde / 100  →  15 / 100  =  0   // tamsayı bölmesi, küsurat atılır
tutar = 19,90 × 3 × (1 − 0) = 59,70 TL
```

Demo çıktısı (mevcut kod): `Kitap x3 → 59.70 TL`, `Toplam → 59.70 TL`.

**Beklediğin 50,75 TL — hatanın olmadığı doğru hesabın sonucu:**

```
59,70 × (1 − 0,15) = 50,745  →  kuruşa yuvarlama: 50,75 TL
```

Demo, bölme sorununu düzeltilmiş varsayımsal hesabı da çalıştırdı: ham değer tam `50.745` çıkıyor ve `Siparis.toplam()`'ın yuvarlamasıyla `50.75` üretiyor — yani düzeltme sonrası bu sipariş tam beklediğin tutarı verir.

**"İndirimsiz siparişler doğru" gözlemi de uyumlu:** hata yalnızca %1–99 arası indirimli satırlarda kendini gösterir. İndirim yoksa çarpan her iki durumda da 1 olduğundan bug etkisiz kalır — müşterilerin şikayetinin neden hep indirimli siparişlerde olması tam da bu.

Özetle: `Kalem.java`'daki `indirimYuzde / 100` tamsayı bölmesi, %15 indirimini yok sayıp satırı tam fiyattan (59,70 TL) hesaplıyor. Bu vakayı düzeltmeden sonra `SiparisTest`'e regresyon testi olarak eklemek için not aldım. Hâlâ hiçbir kod değişikliği yapmadım; onay verirsen düzeltmeyi (`indirimYuzde / 100.0`) ve indirim testlerini ekleyebilirim.