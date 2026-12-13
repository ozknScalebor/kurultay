Evet, tam olarak açıklıyor.

- Brüt: 19,90 × 3 = **59,70 TL**
- Doğru hesap: 59,70 × (1 − 15/100) = 59,70 × 0,85 = **50,745** → özette 50,75 TL görünmeliydi
- Koddaki hesap: `15 / 100` tamsayı bölmesi olduğundan **0** verir → `1 − 0 = 1` → tutar = 59,70 × 1 = **59,70 TL**

Yani özette gördüğün 59,70 TL, indirim %15 yerine %0 uygulanmış hali. Beklediğin 50,75 ile özetteki 59,70 arasındaki fark tamamen Kalem.java:26'daki tamsayı bölmesinden geliyor. İndirimsiz siparişlerin doğru olması da tutarlı: orada `indirimYuzde = 0` ve `0 / 100 = 0` zaten beklenen sonuç.

Hâlâ hiçbir şeyi değiştirmedim.