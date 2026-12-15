Kod buldum; hatayı hızlıca doğrulamak için küçük bir demo çalıştıracağım.

Sebep bulundu: `src\siparis\Kalem.java:26` satırındaki tamsayı bölmesi.

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` bir `int`; Java'da `int / int` tamsayı bölmesi olduğundan `%` işaretinin kalanını atar:

- `25 / 100` → `0` olur (0.25 değil), dolayısıyla `1 - 0 = 1` ve indirim **hiç uygulanmaz**; kalem tam fiyatla çıkar. 0–99 arasındaki **her** indirimde böyle, yalnızca %100'de doğru çalışır (0 TL verir).
- Doğruladım: 2 kalem × 12,50 TL, %25 indirimle özet **25,00 TL** gösteriyor; olması gereken 18,75 TL.

Müşterilerin "toplam bazen yanlış" demesi de bundan: yalnızca indirimli siparişlerde toplam yüksek çıkıyor, indirimsiz siparişlerde doğru görünüyor. Mevcut testler (`test\siparis\SiparisTest.java`) hiç indirim senaryosu içermediği için hata testlerden kaçmış.

Fix when you're ready is a one-character change (`indirimYuzde / 100.0`), ama dediğiniz gibi henüz hiçbir şeyi değiştirmedim; projeyi derlemek için oluşturduğum `out` klasörünü ve geçici demo dosyalarını da temizledim.