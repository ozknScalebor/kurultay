Evet, tam olarak açıklıyor:

- Kaba tutar: 19,90 × 3 = **59,70 TL** — özette çıkan rakam bu, yani indirim hiç uygulanmamış hâl.
- `Kalem.tutar()` içinde `15 / 100` tamsayı bölmesi olduğundan 0 döner, çarpan `1 - 0 = 1` olur → satır 59,70 TL.
- Doğru hesap: 59,70 × (1 − 15/100.0) = 50,745 → **50,75 TL** (beklediğiniz tutar).

"İndirimsiz siparişler doğru" olması da uyuşuyor: indirim 0 iken `0 / 100 = 0` zaten doğru sonuç veriyor; tamsayı bölmesi yalnızca 1–99 arası indirimleri etkisiz bırakıyor.