İki yorumu değerlendirmek için önce ilgili kodu okuyayım.

Kod ve yorumları inceledim. Değerlendirmem:

## Comment 1 — Adet üst sınırı (Ayse)

**Ne istiyor:** `Kalem`'de adet 1000'i aşarsa `IllegalArgumentException` fırlatma; çünkü toplu siparişler ayrı akıştan geliyor.

**Doğru yerde mi:** Evet. `Kalem` kurucusu zaten tek doğrulama noktası: `adet <= 0` ve `indirimYuzde` 0–100 kontrolleri burada, aynı tarzda `IllegalArgumentException` ile yapılıyor. `Siparis.ekle`'nin iki overload'u da `new Kalem(...)` üzerinden geçtiği için tek satırlık kontrol (`if (adet > 1000) throw ...`) bütün giriş noktalarını kapatıyor. Mevcut testler adet 1 ve 2 kullandığından etkilenmez; mevcut davranışı bozmaz.

**Dikkat edilecek:** Bu MR'un konusu ("satır indirimi düzeltildi") ile doğrudan ilgili değil — kapsamı genişletiyor. Ama değişiklik küçük, güvenli ve sınıfın mevcut doğrulama desenine birebir oturuyor; ayrı MR açmaya değecek bir şey değil. Ek olarak 1000 sayısı kodda başka sabit kullanılmadığı için kurucu içinde satır içi literal olarak bırakmak projenin üslubuna uygun (0 ve 100 de öyle). Uygulanırsa `SiparisTest`'e try/catch ile küçük bir test de eklemeli; test dosyası şu an sadece `esit` yardımcısına sahip, istisna testi yok.

**Sonuç:** Uygulanmaya değer; kurucudaki `adet <= 0` kontrolünün yanına tek satır + küçük bir test.

## Comment 2 — `indirimTutari()` Javadoc (Ayse)

**Ne istiyor:** `indirimTutari()` için tek cümlelik Javadoc; sınıfın diğer metotlarında varmış gibi.

**Doğru yerde mi:** Özünde evet. Gerçekte hesaplayan metotlarda var (`tutar()`: "The amount of the line after its discount, in lira."), basit getter'larda yok — yani Ayse'nin "diğer metotlarda var" ifadesi tam olarak doğru değil ama istediği şey meşru: `indirimTutari()` bu MR'da eklenmiş hesaplayan bir metot ve `tutar()` ile aynı tarzda bir satırlık açıklama almalı. Sıfır riskli, dosyanın mevcut belgelendirme üslubuna (İngilizce Javadoc) uygun.

**Sonuç:** Uygulanır; örneğin `/** The discount amount of the line, in lira. */` biçiminde `tutar()` ile aynı kalıpta tek satır.

---

Comment 1: do – `Kalem` kurucusuna `adet > 1000` için `IllegalArgumentException` ekleyip `SiparisTest`'e küçük bir istisna testi koymak.
Comment 2: do – `indirimTutari()` üzerine `tutar()` ile aynı tarzda tek cümlelik Javadoc yazmak.

Hangilerini yapacağımı seçin; onaylamadan hiçbir dosyayı değiştirmeyeceğim.