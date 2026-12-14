Evet, bulduğum neden bu örneği birebir açıklıyor.

## Örneğin kodda gerçekleşeni

`Kalem.tutar()` içinde `indirimYuzde / 100` tam sayı bölmesi olduğu için:

```
15 / 100 = 0        (int / int → int, 0.15 değil!)
tutar = 19,90 × 3 × (1 − 0) = 59,70 TL
```

Yani %15 indirim tamamen yok sayılıyor ve özette görünen **59,70 TL**, indirimsiz brüt tutarın ta kendisi. Senin beklediğin değer ise indirimin uygulanmış hali:

```
19,90 × 3 = 59,70  →  59,70 × 0,85 = 50,745  →  50,75 TL
```

İki nokta örneklingilindiğini doğruluyor:

1. **Çıkan 59,70 tam olarak indirimsiz brüt** — indirim %15,%20,%50 olsa da aynı şekilde brüt çıkardı; çünkü 1–99 arası her yüzde `…/100` ile 0'a yuvarlanıyor.
2. **İndirimsiz siparişlerin doğru olması da tutarlı** — `%0` için `0/100 = 0` zaten doğru sonuç veriyor; hata yalnızca 1–99 arasındaki indirimlerde kendini gösteriyor.

Küçük bir ek not: Bugünü düzelttikten sonra bile mevcut yapı senin beklediğin sonucu verir — `toplam()` zaten `Math.round(50,745 × 100)/100.0` ile 50,75'e yuvarlar. Yani tek kök neden o tam sayı bölmesi; kuruş uyuşmazlığı dediğim ikincil konu bu örnekten bağımsız, nadir görünen bir ayrıntı.

Değişiklik yapmadım. Düzeltmeyi (`indirimYuzde / 100.0`) ve %1–100 indirim testlerini uygulayacağım zaman söylemen yeterli.