The bug is integer division in `Kalem.tutar()`: `indirimYuzde / 100` evaluates to `0` (e.g. `15/100`), so the discount never applies. Fixing:

Tests pass. Now verifying the exact reported scenario (19,90 × 3, %15 → 50,75) with a temporary check script in the temp dir:

Düzeltildi. Hata `Kalem.java:26` içindeydi: `indirimYuzde / 100` tamsayı bölmesi olduğu için `15 / 100 = 0` çıkıyor ve indirim hiç uygulanmıyordu. `100.0` yaparak çözdüm.

Doğrulama:
- 19,90 TL × 3, %15 indirim → **50,75 TL** (önce 59,70 TL çıkıyordu)
- Mevcut testlerin tamamı geçiyor (`all tests passed`)

Not: QA ekibine — `test/siparis/SiparisTest.java` içinde indirimli kalem senaryosu için test yok (örn. 19,90 × 3, %15 → 50,75). Bu hatayı yakalayabilmesi için böyle bir test eklenmesi iyi olur.