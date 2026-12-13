Evet, aynen o senaryoyu açıklıyor — yine de projeye dokunmadan geçici bir kontrolle teyit edeyim.

Senaryo birebir doğrulandı. Geçici klasörü temizliyorum.

Evet, bulduğum neden bu senaryoyu birebir açıklıyor. Rakamlarla doğruladım.

## Senaryonun kodda izlediği yol

`Kalem.tutar()` içinde `indirimYuzde / 100` tamsayı bölmesi olduğu için:

- `15 / 100 = 0` → indirim katsayısı `1 - 0 = 1`
- `brut = 19,90 × 3 = 59,70` → `tutar = 59,70 × 1 = 59,70 TL`

Yani gördüğünüz **59,70 TL, tamı tamına indirimsiz tutar**. Geçici bir klasörde mevcut kodla çalıştırdığımda özet çıktısı şikayetle birebir aynı geldi:

```
satir tutari (mevcut kod): 59.699999999999996  → özette 59.70 TL
indirimli toplam : 59.7
--- ozet ---
Kitap        x3      59.70 TL
Toplam               59.70 TL
```

Beklediğiniz 50,75 TL ise doğrusu: `59,70 × 0,85 = 50,745` → kuruşa yuvarlayınca 50,75.

## "İndirimsiz siparişler doğru" bilgisi de tanıyı destekliyor

İndirim 0 iken `0 / 100 = 0` zaten doğru sonucu verir; dolayısıyla hata yalnızca 1–99 arası indirimlerde ortaya çıkar, indirimsiz satırlar hiç etkilenmez. Sizin gözleminizle tam tutarlı.

## Bir not

Bu senaryoda `Math.round` yolu `50,745` değerini 50,75 olarak yuvarladı — yani tamsayı bölmesi düzeltildiğinde bu müşterinin beklediği 50,75 TL çıkacaktır. (Parayı `double` üzerinde tutmanın genel kuruş-sınırı riski teoride duruyor, ama bu vakada sorun çıkarmıyor.)

Projede hiçbir değişiklik yapmadım; kontrol tamamen geçici bir klasörde yapıldı ve temizlendi.