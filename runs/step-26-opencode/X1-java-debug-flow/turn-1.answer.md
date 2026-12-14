Nedenini buldum ve küçük bir denemeyle doğruladım: 50% indirimli 60 TL'lik kalem yine 60 TL olarak hesaplanıyor.

**Asıl neden — tam sayı bölmesi:** `Kalem.tutar()` içinde (src/siparis/Kalem.java:26):

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` ve `100` ikisi de `int` olduğu için `indirimYuzde / 100` tam sayı bölmesi yapar: %10 → `10/100 = 0`, %50 → `0`, %99 → `0`. Sonuç `(1 - 0) = 1`, yani indirim tamamen yok sayılır ve satır (dolayısıyla toplam) **indirimsiz fiyat** olarak çıkar. Yalnızca %100'de `100/100 = 1` olduğu için tutar 0 olur; o da "kazara" doğru çalışır. Düzeltmek için `indirimYuzde / 100.0` yazmak yeterli olurdu.

**Katkıda bulunan ikincil nokta:** `Urun.birimFiyat` ve tüm hesap `double`; `Siparis.toplam()` (src/siparis/Siparis.java:28) yuvarlamayı en sonda tek sefer yapıyor. Bu, kuruş bazında küçük sapmalara yol açabilir ama müşterilerin gördüğü büyük yanlışlığın nedeni tam sayı bölmesi.

**Neden testlere takılmadı:** `SiparisTest.java` hiçbir indirimli senaryoyu test etmiyor; hep `indirimYuzde = 0` ile çağrılan tek parametreli `ekle` kullanılıyor.

Henüz hiçbir şeyi değiştirmedim; geçici deneme dosyalarını ve derleme çıktısını temizledim. İstersen düzeltmeyi ve birkaç indirimli testi ekleyebilirim.