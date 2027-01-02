The bug is visible in `Kalem.tutar()` — let me check the test to confirm expectations, then run it.

Testte indirim senaryosu yok; hata `Kalem.tutar()` içinde belli: `indirimYuzde / 100` iki `int` arasında tam sayı bölmesi olduğu için 15 ÷ 100 = 0 çıkıyor ve indirim tamamen yok sayılıyor. Düzeltiyorum:

Mevcut testler geçti. Şimdi kişinin verdiği senaryoyu (19,90 TL × 3, %15) doğrulayayım — yardımcı dosyayı proje dışında tutacağım:

Senaryo artık doğru: tutar 50,745 → toplam kuruşa yuvarlanmış 50,75 TL. Yardımcı dosyaları temizleyeyim:

Düzeltildi. Tek satırlık değişiklik `src/siparis/Kalem.java:26` içinde:

**Neden:** `tutar()` metodu `indirimYuzde / 100` hesaplıyordu; iki taraf da `int` olduğu için tam sayı bölmesi yapılıyor ve `15 / 100 = 0` çıkıyordu. Böylece indirim hiç uygulanmıyor, satır tutarı brüt tutara eşit kalıyordu (19,90 × 3 = 59,70 TL).

**Düzeltme:** Bölen ondalıklı yapılıp indirim artık doğru uygulanıyor:
```java
return brut * (1 - indirimYuzde / 100.0);
```

**Doğrulama:**
- Derleme ve mevcut testler geçti (`all tests passed`).
- Verdiğiniz senaryo: 19,90 TL × 3, %15 indirim → satır tutarı 50,745 TL, sipariş toplamı kuruşa yuvarlanmış **50,75 TL** ✓

**QA ekibine not:** `test/siparis/SiparisTest.java` içinde indirimli kalem senaryosu yok; bu hata tam da bu yüzden testlerden kaçmış. İndirimli satır için bir test eklenmesi iyi olur (örn. 19,90 × 3, %15 → 50,75 beklenir; ayrıca %100 indirim ve çoklu kalem + indirim kombinasyonu da denenebilir).