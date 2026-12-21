## Kapanış

MR, `Siparis.toplam()` içindeki yuvarlamayı "sadeleştiriyor": `Math.round(t * 100) / 100.0` ifadesindeki `/ 100.0` yerine `/ 100` yazıyor.

Ne yazık ki bu bir sadeleştirme değil, bir davranış değişikliği: `Math.round(double)` bir `long` döndürdüğünden, int `100` ile bölme tam sayı bölmesine dönüşür ve toplamın kuruşları kaybolur (55.37 → 55.0). Müşteriye gösterilen `ozet()` bu toplamı kullandığı için yanlış tutar görünür. Bunu blocker olarak kaydettim; öneri, eski `/ 100.0` yazımını geri koymak.

Ek not: Mevcut testler yalnızca tam liralık toplamları (25.00, 55.00, 0.00) kontrol ettiği için bu regresyon testlerden geçer — kuruşlu bir toplam kullanan bir test bu durumu yakalardı; bunu da aynı yorumda belirttim.

Çağıranları (`ozet()`, `SiparisTest`) ve `Kalem.tutar()`'ı okudum; toplamı kullanan başka kod yok. Kod derlemesi veya test koşması bu ortamda yapılamadığı için çalışma zamanı davranışını kod okuyarak değerlendirdim; tek satırlık değişikliğin analizi buna dayanır.

Değişiklik bu haliyle birleştirilmemeli: `/ 100.0` geri getirilmeli ve kuruşlu bir toplamı doğrulayan bir test eklenmeli.
- src/siparis/Siparis.java:28 [blocker] Bu sadeleştirme yuvarlamayı bozar: Math.round(t * 100) bir long döner, 100 (int) ile bölme long tam sayı bölmesi olur ve kuruşlar kaybolur — örn. t = 55.37 için sonuç 55.37 yerine 55.0 döner. ozet() bu toplamı müşteriye yazdırdığı için müşteri yanlış toplam görür. Mevcut testler yalnızca tam liralık toplamları (25.00, 55.00) kontrol ettiği için bu regresyon testlerde yakalanmaz; kuruşlu bir toplam içeren test eklenmeli.