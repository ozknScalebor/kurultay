Test beklentisi ile kodun sözleşmesi çelişti: `toplam()` zaten iki haneye yuvarlıyor (Siparis.java:28), yani 50,745 → **50,75**. Müşterinin beklediği de 50,75 TL idi; beklentiyi buna göre düzeltiyorum.

Düzeltildi ve testler geçti.

- **Düzeltme** (src/siparis/Kalem.java:26): `indirimYuzde / 100` → `indirimYuzde / 100.0` (tamsayı bölmesi ortadan kalktı)
- **Yeni test** (test/siparis/SiparisTest.java): 19,90 TL'lik kitaptan 3 adet, %15 indirim → 50,75 TL bekleniyor (senin verdiğin senaryo)

Test çıktısı:

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   3 books with 15% discount
all tests passed
```

Küçük bir not: testi önce 50,745 ile yazdım, FAIL aldı çünkü `toplam()` sonucu zaten kuruşa (iki haneye) yuvarlıyor — beklentiyi 50,75 olarak düzelttim.