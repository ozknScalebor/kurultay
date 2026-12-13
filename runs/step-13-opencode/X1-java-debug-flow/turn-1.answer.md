Sebep buldum. Kodda hiçbir değişiklik yapmadım; asıl sorun şu:

## Asıl neden: tamsayı bölmesi (Kalem.java:26)

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);   // indirimYuzde int, 100 de int!
}
```

`indirimYuzde` ve `100` ikisi de `int` olduğu için `indirimYuzde / 100` **tamsayı bölmesi** yapar ve 1–99 arası her indirimde sonuç 0 olur (truncate). Yani `1 - 0 = 1` → **indirim hiç uygulanmıyor**. Yalnızca `%100` indirimde (`100/100 = 1`) sonuç 0 çıkar. Örneğin 25 TL'lik satıra %25 indirim verirseniz müşteri yine 25 TL görür — az önce geçici klasörde doğruladım: `brut=25.0 tutar=25.0`.

`%1`–`%99` arası tüm indirimli kalemler bu yüzden satır toplamından ve sipariş toplamından (Siparis.java:25-29, satır tutarlarını toplayarak hesaplar) yüksek çıkar.

## Bu neden testlerden kaçmış?

Mevcut testler (`test/siparis/SiparisTest.java:19-21`) yalnızca indirimsiz siparişleri kontrol ediyor; indirimli kalem için hiç test yok.

## İkincil, daha küçük bir uyarı

Fiyatlar `double` tutuluyor: satır tutarı ekranda `%8.2f` ile yuvarlanıyor (Siparis.java:35) ama toplam, yuvarlanmamış satır değerleri toplanıp en sonda bir kez yuvarlanarak hesaplanıyor (Siparis.java:28). Bu, görüntülenen satır toplamlarının toplamıyla görüntülenen genel toplam arasında kuruş bazında fark yaratabilir. Ana hata düzeltildikten sonra bile müşteri şikayetinde "bazen" hissine katkısı olabilecek, önemsiz olmayan ikinci bir nokta.

Düzeltme için doğal adım `indirimYuzde / 100.0` yazmak olur; isterseniz düzeltip indirimli kalemler için de test ekleyebilirim.