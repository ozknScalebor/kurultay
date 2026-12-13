Düzelttim ve testler geçiyor:

- **Düzeltme:** src\siparis\Kalem.java:26 → `indirimYuzde / 100.0` (tamsayı bölmesi giderildi).
- **Yeni testler** (test\siparis\SiparisTest.java): senin örneğin — 19,90 TL Kitap × 3, %15 indirim; hem satır tutarı (50,745) hem sipariş toplamı (50,75) kontrol ediliyor.
- **Test sonucu:** 5/5 geçti (`all tests passed`), eskiler de bozulmadı.

Özet çıktısı artık müşterinin beklediği gibi:

```
Kitap        x3      50.75 TL
Toplam               50.75 TL
```

Not: `toplam()` hâlâ double ile çalışıyor; çok kalemlidir siparişlerde kuruş hassasiyeti kritikse ileride BigDecimal/kuruş-tabanlı tam sayı hesaba geçmek sağlam olur.