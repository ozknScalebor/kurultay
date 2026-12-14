Kurultay checked this issue and found nothing to change:
KUR-3 görevini inceliyorum: `Siparis.toplam` kuruşa (iki ondalık basamağa) yuvarlanmalı. Önce kaynak kodu okuyayım.

Görev: `Siparis.toplam` kuruşa (2 ondalık basamak) yuvarlanmalı; `10,005` gibi ara değerler ekranda 3 basamakla görünmemeli. Kodu okudum — `toplam()` içinde `Math.round(t * 100) / 100.0` yuvarlaması ve `ozet()` içinde `%8.2f` biçimlendirmesi zaten var. Önce projenin derleme/test komutlarını çalıştırıp durumu doğrulayayım.

Derleme ve testler geçti. Şimdi asıl senaryoyu (ara değer `10,005` gibi üç basamaklı olabilir mi) geçici bir yardımcı dosyayla doğrulayacağım; işi bitince sileceğim.

Dikkat çeken bir şey buldum: yardımcı testte `%50` indirim uyguladım ama kalem tutarı `20,01` çıktı — `Kalem.tutar()` içinde `indirimYuzde / 100` tam sayı bölmesi olduğu için indirim tamamen etkisiz kalıyor. Bu, yuvarlama konusunun dışında ayrı bir kusur; KUR-3'ün kapsamı sadece toplamın kuruşa yuvarlanması olduğu için ona dokunmuyorum, ama son raporda belirteceğim. Ara değer senaryosunu indirim olmadan (birim fiyat 3,335 × 3 adet = 10,005) yeniden kuruyorum.

Doğrulama tamam: `10,005` ara değerinde `toplam()` kuruş katı (`10,0`) dönüyor ve ekranda `10,00 TL` iki basamakla görünüyor. Kod KUR-3'ü zaten sağlıyor — değişiklik gerekmiyor. Şimdi geçici yardımcı dosyaları sileyim ve çalışma alanını temiz duruma getirip kontrol edeyim.

**Durum: Kod KUR-3'ü zaten sağlıyor — değişiklik yapılmadı** (görev metni bu durumda yalnızca durumu yazmayı istiyor).

Kanıtlar:

- `src/siparis/Sipar

If something is still missing, say what in the description or in a comment with @kurultay.