Kodu inceleyeyim.

Şimdi koddaki hesaplamayı doğrulamak için küçük bir deneme yapıp (proje dosyalarına dokunmadan) kanıt göstereyim:

Buldum ve doğruladım. Sorunun nedeni `Kalem.tutar()` içindeki **tamsayı bölmesi** (src/siparis/Kalem.java:26):

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` bir `int`; `indirimYuzde / 100` ifadesi Java'da **tamsayı bölmesi** olduğu için 0–99 arası tüm indirimlerde 0 döner. Yani `10 / 100 = 0` olur ve satır tutarı indirim hiç uygulanmadan kârşılığı `brut * 1` çıkıyor. Yalnızca `%100` indirimde (`100/100 = 1`) sonuç doğru. Bu yüzden hata "bazen, özellikle indirimli ürünlerde" görünüyor — indirimsiz kalemler hep doğru.

Denememde `12.50 TL x 2` ürün, `%10` indirimle 25.00 TL gösterdi (beklenen 22.50 TL).

Yapılacak düzeltme (henüz değiştirmedim): bölmeyi ondalıklı yapmak, örneğin `indirimYuzde / 100.0`.

Not: İkincil bir ayrıntı olarak, `Siparis.toplam()` satır tutarlarını yuvarlamadan toplayıp en sonda tek seferde yuvarladığı için (src/siparis/Siparis.java:25-29), özetteki satır satırları toplamıyla gösterilen toplam arasında birkaç kuruşluk farklar da oluşabilir — ama asıl sorun tamsayı bölmesi.