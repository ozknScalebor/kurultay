Evet, tam olarak bunu açıklıyor.

`Kalem.tutar()` içindeki `indirimYuzde / 100` tam sayı bölmesi: `15 / 100 = 0` çıkar, çarpan `(1 - 0) = 1` olur. Yani:

- Brüt: `19,90 × 3 = 59,70 TL`
- Çarpan: `1 - (15/100)` = `1 - 0` = `1` (15'in değil 0'ın!)
- Satır: `59,70 × 1 = 59,70 TL` — özette gördüğün değer

Beklediğin 50,75 TL ancak çarpan `0,85` olduğunda çıkar (`59,70 × 0,85 = 50,745` → 50,75).

İndirimsiz siparişlerin doğru olması da tutarlı: `0/100 = 0` → çarpan zaten `1`. Yani kod tüm indirimleri (1–99%) sessizce yok sayıyor; %100 hariç. Satır toplamı özete aynen yansıyor, toplam da bu yanlış satırların üzerine kuruluyor.