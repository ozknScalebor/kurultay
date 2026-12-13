İnceledim; hiçbir şeyi değiştirmedim. Sebep şu:

**Asıl hata — tamsayı bölmesi:** `src\siparis\Kalem.java:26`

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` bir `int`; Java'da `indirimYuzde / 100` **tamsayı bölmesi** olduğundan sonuç sıfıra yuvarlanır. Yani 1–99 arasındaki her indirimde `indirimYuzde / 100 == 0` çıkar, `(1 - 0) = 1` olur ve **indirim tamamen yok sayılır**. Örneğin %50 indirimli 30,00 TL'lik kalem 15,00 TL yerine 30,00 TL yansır; toplam da indirimsiz fiyat çıkar. Yalnızca `%100` indirim doğru çalışır (100/100 = 1). Bu yüzden şikayetler özellikle indirimli siparişlerde. Düzeltme ileride `100` yerine `100.0` yazmak olur — ama siz söyleyene kadar dokunmuyorum.

**İkincil, daha küçük tutarsızlık:** `Siparis.ozet()` her satırı `%.2f` ile ayrı ayrı yuvarlayıp gösterirken (`Siparis.java:35`), `toplam()` yuvarlanmamış satır tutarlarını toplayıp en sonda tek seferde yuvarlıyor (`Siparis.java:28`). Müşteri ekrandaki satır tutarlarını toplarsa toplamdan bazen 1 kuruş sapabilir. Bu, indirimdeki ana hatayı maskeleyebilir/üzerine binebilir.

Bir de mevcut testler hiç indirim senaryosunu kapsamıyor (`test\siparis\SiparisTest.java`), bu yüzden hata testlerden kaçmış. İsterseniz düzeltip indirimli testleri de ekleyeyim.