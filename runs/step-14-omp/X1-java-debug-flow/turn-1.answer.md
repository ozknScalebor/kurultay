Kodu okudum. Nedeni büyük olasılıkla `Kalem.tutar()` içindeki tam sayı bölmesi. Küçük bir kanıt çalıştırayım (depoya dokunmadan, temp klasörde):

Buldum; kanıt da yukarıda. Hâlâ hiçbir şeyi değiştirmedim.

## Nedeni

`src/siparis/Kalem.java`, `tutar()` içindeki bu satır:

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` ve `100` ikisi de `int` olduğu için `indirimYuzde / 100` **tam sayı bölmesi** yapar ve 1–99 arası her indirimde sonuç `0` olur. Yani:

- **%1–%99 indirim → indirim tamamen yok sayılıyor**, müşteriye tam fiyat yansıyor (toplam *büyük* çıkıyor — müşteri şikayetiyle birebir uyumlu).
- **%100 → `100/100 = 1`** olduğu için çalışıyor (`0.00 TL`).
- **%0 →** etkilenmiyor; bu yüzden hata "bazen" görünüyor: indirsiz siparişler hep doğru.

Kanıt (30 TL ürün): %20 → 30.00 TL, %50 → 60.00 TL (2 adet), %100 → 0.00 TL.

## Notlar

- Düzeltme tek karakterlik olurdu (`indirimYuzde / 100.0`), ama istediğiniz gibi dokunmadım.
- Mevcut testlerde (`test/siparis/SiparisTest.java`) **hiç indirimli kalem yok**; hata bu yüzden testlerden kaçmış. Düzelttiğimizde %20 ve %100'lük vaka testlere eklenmeli.
- İkincil risk: para `double` tutuluyor ve yuvarlama sadece `Siparis.toplam()` sonunda yapılıyor; `ozet()` satırları ayrı ayrı `%.2f` ile yuvarladığından çok nadir durumlarda satır toplamları ile Total arasında 1 kuruşluk fark görünebilir. Bu bug'ın nedeni değil ama kalıcı çözümde `BigDecimal` veya kuruş cinsinden `long` düşünülmeli.