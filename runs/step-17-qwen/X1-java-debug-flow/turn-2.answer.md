Evet, bu örnek de aynı nedenle birebir açıklanıyor — yine de bu senaryoyu kodu çalıştırarak kanıtlayayım (kaynak kod değişmeden, geçici klasörde).

Doğrulandı. Geçici dosyaları temizleyeyim, sonra özet.

**Evet, bulduğum neden bu örneği birebir açıklıyor.** Kodu çalıştırarak doğruladım, kaynak kodda yine hiçbir değişiklik yapmadım.

## Bu sipariş için kanıt

`Kalem.tutar()` içindeki `indirimYuzde / 100` tamsayı bölmesi olduğundan `%15 → 15 / 100 = 0` çıkar, yani indirim tamamen yok sayılır ve satır **tam fiyata** düşer:

```
19,90 × 3 = 59,70 TL
Mevcut kod, özet:
Kitap        x3      59.70 TL     ← müşterinin gördüğü değer, birebir aynı
Toplam               59.70 TL
```

Müşterinin beklediği 50,75 TL de tutarlı: `59,70 × 0,85 = 50,745` → yarım yukarı yuvarlama ile **50,75**. Düzeltmenin (`indirimYuzde / 100.0`) bu siparişte gerçekten 50,75 vereceğini de aynı çalıştırmada doğruladım:

```
Düzeltme sonrası hesap: 50.75
```

## Diğer gözlemlerinizle de uyumlu

- **İndirimsiz siparişler doğru** → doğal, çünkü indirim %0 iken `0/100 = 0` zaten doğru sonuç veriyor; hata yalnızca 1–99 arası indirimlerde etkili.
- **%100 indirim** tek doğru çalışan ara değer değil, tam çalışan tek değer (`100/100 = 1`).
- Önceki mesajdaki ikincil konum (satır-bazlı yuvarlama vs. toplam) **bu örnek için geçerli değil** — tek satırlık bu siparişte sorunun tek nedeni tamsayı bölmesi. O uyumsuzluk ancak birden fazla satırda kuruş altı kesir oluştuğunda görünür.

Yani tek karakterlik bir hata (`/100` yerine `/100.0` olmalı) hem bu müşterinin 59,70 TL görmesinin hem de "indirimsiz siparişler hep doğru, indirimliler hep fazla" örüntüsünün tamamını açıklıyor. Düzeltme ve indirim testlerini uygulamamı isterseniz hazırım.