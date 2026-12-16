Önce ilgili dosyaları okuyup sorunu inceleyeceğim.

`Kalem.tutar()` içindeki `indirimYuzde / 100` ifadesinde iki `int` bölünüyor: tam sayı bölmesi yüzünden %15 → `15/100 = 0` oluyor ve indirim uygulanmıyor (19,90 × 3 = 59,70 çıkmasının sebebi bu). Ondalıklı bölmeye çevirip derleyip testleri koşturacağım.

Şimdi derleyip mevcut testleri koşturuyorum:

Mevcut testler geçti. Şimdi rapor edilen senaryoyu (19,90 TL × 3, %15 → 50,75 TL) geçici bir kontrol dosyasıyla doğruluyorum:

Sonuç 50,75 — beklendiği gibi. Geçici kontrol dosyasını ve derlenmiş sınıfını temizliyorum:

Düzeltildi. Satır indirimi artık toplama yansıyor.

**Kök neden:** `src\siparis\Kalem.java` içindeki `tutar()` metodunda `indirimYuzde / 100` ifadesinde iki `int` bölünüyordu; tam sayı bölmesi nedeniyle %15 → `15/100 = 0` oluyor, indirim hiç uygulanmıyor ve 19,90 × 3 = 59,70 TL çıkıyordu.

**Değişiklik:** `indirimYuzde / 100` → `indirimYuzde / 100.0` (ondalıklı bölme).

**Doğrulama:**
- Derleme ve mevcut testler: `all tests passed` (3/3).
- Rapor edilen senaryo: 19,90 TL × 3, %15 indirim → `toplam()` = **50.75 TL** ✓ (geçici bir kontrol sınıfıyla doğrulandı, dosyalar temizlendi; projede yalnızca `Kalem.java` değişti).

**QA ekibine not:** `test\siparis\SiparisTest.java` içinde satır indirimini hiç kapsayan test yok (eksik test). İndirimli kalem davranışını sabitlemek için bir test eklenmesi iyi olur; örneğin 19,90 TL × 3 adet, %15 indirim için `toplam()` beklenen 50,75 TL — ayrıca %0 ve %100 uç değerlerinin `Kalem.tutar()` üzerinden kontrolü faydalı olur.