Müşterinin gördüğü toplamın hesaplandığı yer `Kalem.tutar()` (src/siparis/Kalem.java:26). Orada şüpheli bir satır var:

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` bir `int`; `indirimYuzde / 100` **tam sayı bölmesi** olduğu için 1–99 arası tüm indirimlerde sonuç 0 çıkar, yani indirim hiç uygulanmaz ve müşteri tam fiyat öder (100'de ise tesadüfen 0 çıkar). Bunu, projeyi değiştirmeden geçici klasörde küçük bir kontrolle doğrulayayım:

Nedeni bulundu, doğrulandı. Kodda hiçbir şey değiştirmedim.

## Asıl neden: tam sayı bölmesi — src/siparis/Kalem.java:26

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` `int` olduğu için `indirimYuzde / 100` **tam sayı bölmesi** yapar: 1–99 arası tüm indirimlerde sonuç 0 çıkar, yani indirim hiç uygulanmaz ve toplam **tam fiyat** olarak çıkar. 100'de ise tesadüfen 1 çıkıp tutarı sıfırlar. Geçici klasörde doğrulama yaptım:

```
indirim  50 -> 19.99 TL (beklenen 10.00)   ← indirim yok sayıldı
indirim  25 -> 79.96 TL (beklenen 59.97)   ← indirim yok sayıldı
indirim 100 -> 0.00 TL                     ← sadece bu doğru çalışıyor
```

Mevcut testler (test/siparis/SiparisTest.java) hiç indirimli kalem içermediği için bu hata yakalanmamış. İndirimsiz siparişler etkilenmediği için şikâyetler "özellikle indirimli ürünlerde" şeklinde geliyor.

## İkincil, daha küçük risk: `double` ile para + iki farklı yuvarlama

- `Siparis.toplam()` (src/siparis/Siparis.java:28) tüm kalemleri `double` olarak toplayıp bir kez yuvarlarken, `ozet()` (src/siparis/Siparis.java:35) her satırı ayrı ayrı `%.2f` ile yuvarlayıp gösteriyor. İkili kayan nokta gürültüsü nedeniyle müşterinin gördüğü satır toplamlarının cebinden yaptığı hesap ile gösterilen genel toplam arasında 1 kuruşluk farklar görülebilir. Kalıcı çözüm genelde `BigDecimal` (ya da en azından kuruş cinsinden `long`) ile hesap yapmaktır.

Düzeltmeye geçmemi istersen `indirimYuzde / 100.0` tek satırlık asıl düzeltme olur; istersen testlere de indirimli senaryoları ekleyerek ilerlerim.