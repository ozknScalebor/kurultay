`Kalem.tutar()`'ı düzeltiyorum — tamsayı bölmesi hatasının yanında, senin beklentin olan 50,75 TL'yi (50,745 → yukarı yuvarlama) tutturmak için kuruşa exact (BigDecimal) hesap + HALF_UP yuvarlama kullanıyorum:

Test dosyasına müşterinin senaryosunu yakalayan testi ekliyorum:

Testler geçti. Müşterinin gördüğü özeti de hızlıca teyit edeyim:

Düzeltildi, testler geçti.

**Değişiklikler:**
- `Kalem.tutar()` (Kalem.java:25-30): Hesap artık `BigDecimal` ile yapılıyor (`(100 - indirimYuzde) / 100` çarpanıyla) ve sonuç kuruşa `HALF_UP` ile yuvarlanıyor. Böylece hem tamsayı bölmesi hatası giderildi hem de `19,90 × 3 × 0,85 = 50,745` değeri beklentinizdeki gibi **50,75** olarak yuvarlanıyor (double ile 50,74'e düşüyordu). Ek olarak her satır kuruşa yuvarlandığı için özetteki satır toplamları ile "Toplam" satırı artık her zaman tutarlı.
- `SiparisTest.java:23-25`: Senaryoyu yakalayan test eklendi (`19,90 TL × 3, %15 indirim → 50,75`) ve %100 indirim uç durumunu koruyan bir test de ekledim.

**Test sonucu:**
```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   three books with 15% discount
ok   a fully discounted line
all tests passed
```

Müşterinin gördüğü özet artık: `Kitap x3  50.75 TL / Toplam 50.75 TL`. Geçici doğrulama dosyalarını ve `out` klasörünü temizledim; projede yalnızca bu iki dosyanın değişikliği var.