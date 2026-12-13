Evet, bulduğum neden bu örnek birebir açıklıyor. Henüz bir değişiklik yapmadım.

Hatalı hesap `D:\a\_temp\run-work\java-siparis\java-siparis\src\siparis\Kalem.java:24-27` içinde:

```java
double brut = urun.birimFiyat() * adet;
return brut * (1 - indirimYuzde / 100);
```

Sizin örnek için adım adım:

1. Ürün fiyatı: `19,90 TL`
2. Adet: `3`
3. Brüt tutar: `19,90 * 3 = 59,70 TL`
4. `indirimYuzde` değeri: `15`
5. Java burada `15 / 100` işlemini **tam sayı bölmesi** olarak yapar.
6. Sonuç `0,15` değil, `0` olur.
7. Dolayısıyla indirim çarpanı `1 - 0 = 1` kalır.
8. Satır tutarı `59,70 * 1 = 59,70 TL` çıkar.

Yani özetteki `59,70 TL`, aslında indirimin hiç uygulanmadığı brüt tutar. Beklenen hesap şöyle olmalıydı:

```text
59,70 TL * (1 - 0,15) = 50,745 TL
```

Kuruşa yuvarlandığında müşterinin görmesi beklenen değer:

```text
50,75 TL
```

Bu, `indirimsiz siparişler doğru` bilgisini de açıklıyor. İndirim `%0` olduğunda `0 / 100` zaten `0` olur ve sonuç etkilenmez. `%100` indirimde de `100 / 100` sonucu `1` olduğu için sonuç doğru çıkar. Ancak `%1` ile `%99` arasındaki tüm gerçek indirimlerde tam sayı bölmesi nedeniyle indirim yok sayılır. Sizin örnekteki `%15` tam olarak bu aralığa giriyor.

Özetle: Evet, tek kök neden bu. İlgili satır düzeltilirken bölmenin ondalıklı yapılması gerekir, örneğin mantıksal olarak:

```text
indirimYuzde / 100.0
```

Şu anda kodda hiçbir değişiklik yapmadım.