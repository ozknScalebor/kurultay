Güzel bir örnek — tam da birebir açıklıyor. Projeye dokunmadan sizin vakanızla hızlıca doğrulayayım:

Bir detayı da netleştirmek için düzeltme sonrası ne çıkacağını da hızlıca ölçeyim:

Evet — bulduğum neden bu vakayı birebir açıklıyor. Üstelik gördüğünüz iki ayrı belirtiyi de aynı nedenle açıklıyor.

## Sizin örnek üzerinden

`src/siparis/Kalem.java` satır 26: `indirimYuzde / 100` tam sayı bölmesi olduğu için `15 / 100 = 0` çıkar, ifade `(1 - 0) = 1` olur ve satır tutarı brüte eşit kalır:

| | |
|---|---|
| Brüt: 19,90 × 3 | 59,70 TL |
| Kodun hesapladığı: 59,70 × **(1 − 15/100 = 0)** | **59,70 TL** ← özette gördüğünüz |
| Doğru: 59,70 × (1 − 0,15) | 50,745 → kuruşa yuvarlanınca **50,75 TL** ← beklediğiniz |

Çalıştırdığım doğrulamada özet çıktısı da aynen şikâyet ettiğiniz gibi çıktı:

```
Kitap        x3      59.70 TL
Toplam               59.70 TL
```

Yani özetteki 59,70 TL, %15'in tamamen yok sayıldığı brüt tutarın ta kendisi.

## "İndirimsiz siparişler doğru" da bu nedenle uyumlu

İndirim 0 iken `0 / 100` zaten `0` olduğundan sonuç değişmiyor; hata yalnızca **1–99 arası indirimlerde** ortaya çıkıyor. %0 ve %100 tek doğru çalışan uçlar (100'de `100/100 = 1` olduğu için tam indirim uygulanıyor). 15 bu aralığın içinde — bu yüzden tam sizin vakanız gibi çarpılıyor.

## Küçük bir not

Hesapta `19.90 * 3 = 59.699999999999996` gibi double hassasiyet kayması görülüyor; bu örnekte özetin kuruşa yuvarlaması (`Math.round(t*100)/100.0`) yine doğru 50,75'i üretiyor, yani şikâyetin nedeni değil. (Daha kalıcı güvence istenirse para için `BigDecimal` düşünülebilir — ama o ayrı bir iş.)

Özet: tek hata `int / int` bölmesi; `100.0` yazılması hâlinde sizin örnek 50,75 TL çıkacak. Hâlâ hiçbir şeyi değiştirmedim; projeye dokunmadım, geçici kontrol dosyalarını da sildim.