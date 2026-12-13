Evet, tam olarak bunu açıklıyor. `Kalem.tutar()` içinde `15 / 100` tamsayı bölmesi olduğu için `0` verir; sonuç `brut * (1 - 0) = brut` olur:

- Brut: 19,90 × 3 = **59,70 TL** → özette çıkan ve gördüğün tutar bu (indirim uygulanmamış).
- Doğru hesap: 59,70 × (1 − 0,15) = 50,745 ≈ **50,75 TL** — beklediğin tutar.

Yani `indirimYuzde / 100` ifadesi %1–99 arasındaki tüm indirimleri sessizce sıfırlıyor; indirimsiz siparişlerdeki çarpım (birimFiyat × adet) bu hatadan etkilenmediği için onlar doğru. İstersen düzeltip bu örnek senaryoyu da teste ekleyeyim.