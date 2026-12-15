Evet, tam olarak bunu açıklıyor.

`indirimYuzde / 100` burada `15 / 100` → Java'da tamsayı bölmesiyle **0** çıkar. Sonuç: `19,90 × 3 × (1 − 0) = 59,70` — özette gördüğün sayı, indirim hiç uygulanmamış satır tutarının ta kendisi. İndirim uygulanmış olsaydı 59,70 × 0,85 = 50,745 → 50,75 TL olurdu, yani beklediğin değer.

"İndirimsizler doğru" da uyumlu: indirim 0 iken `0 / 100 = 0`, yani bozuk formül indirimsiz kalemlerde zaten doğru sonucu veriyor. Hata yalnızca 1–99 arasındaki indirimlerde kendini gösteriyor; senin örneğin (%15) de tam bu aralıkta.