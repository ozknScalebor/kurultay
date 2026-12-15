Evet, birebir açıklıyor. Sayıları denetleyelim:

- **Brüt:** 19,90 × 3 = **59,70 TL** — özette çıkan tutar tam olarak bu, yani indirim hiç uygulanmamış hâl.
- **Kod ne yapıyor:** `Kalem.tutar()` içinde `indirimYuzde / 100` → `15 / 100` tam sayı bölmesi olduğu için **0** verir. `1 - 0 = 1` ile satır `59,70 TL` olur. Özetteki 59,70 TL bunun aynısı.
- **Beklenen:** `59,70 × (1 - 15/100.0) = 59,70 × 0,85 = 50,745` → iki haneye yuvarlanınca **50,75 TL**. Müşterinin beklediği tutar da tam olarak bu.

Yani "%15 gibi bir *kısmi* indirimde indirim sessizce yok sayılıp tam fiyat yazılıyor" tespiti, bu vakayı uç uca uçuna açıklıyor. İndirimsiz siparişlerin doğru olması da tutarlı: `0 / 100 = 0` olduğundan indirim yokken hesap zaten doğru çıkıyor; yalnızca %100 indirim doğru çalışıyor.

Bir önceki turda geçici kontrol programıyla aynı davranışı doğrudan gözlemlemiştim (%50 indirimli 30,00 TL ürün 30,00 TL çıkmıştı); bu vaka da aynı mekanizmanın 19,90 × 3, %15 örneği. Hiçbir şey değiştirmedim; istediğinizde `tutar()`'daki bölmeyi `100.0` yapacak ve indirimli satırları kapsayan testleri ekleyeceğim.