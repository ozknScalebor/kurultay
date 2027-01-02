## Kapanış

Değişiklik, `Urun` sınıfına yüzde cinsinden indirimle birim fiyatı veren yeni bir public metot (`indirimliFiyat`) ekliyor; constructor ve getter'lar içerik olarak değişmemiş, mevcut çağıranlar (Kalem, Siparis, testler) etkilenmemiş. Metodun kendisinde `yuzde / 100` integer division olduğu için 1–99 arası tüm indirimler sessizce uygulanmadan tam fiyat dönüyor; ayrıca `yuzde` için javadoc'ta vaat edilen 0–100 kontrolü yok ve yeni davranış SiparisTest'te hiç kapsanmıyor.

Siparis.java ve projenin geri kalanında `indirimliFiyat` için başka bir kullanım olmadığını, projeyi derlemeden/çalıştırmadan yalnızca okuyarak doğruladım; mevcut test bu haliyle `indirimliFiyat`'ı hiç çağırmadığı için değişiklik olmadan da geçer.

Projede kullanıldığı yer bulunamayan yeni metotlar: `Urun.indirimliFiyat` (src/siparis/Urun.java:19)
- src/siparis/Urun.java:20 [blocker] `yuzde / 100` iki `int` arasında integer division olduğu için 1–99 arasındaki tüm yüzdelerde bölüm 0 çıkar ve metot indirim uygulamadan tam `birimFiyat` döner: `indirimliFiyat(10)` → 12.50, beklenen 11.25. Yalnızca `yuzde >= 100`'de sonuç değişiyor. 100.0 yazarak float division'a zorlayın.
- src/siparis/Urun.java:19 [minor] Javadoc 0–100 vadeder ama `yuzde` için hiçbir kontrol yok; bölme düzeltildikten sonra `indirimliFiyat(150)` negatif fiyat döndürür — bu da constructor'daki "price cannot be negative" invariant'ıyla çelişir. Kalem'in constructor'ındakiyle aynı kontrolü (Kalem.java:11) return'den önce ekleyin.
- src/siparis/Urun.java:19 [nit] Yeni davranış için test yok: SiparisTest'e `indirimliFiyat` için bir case eklenseydi (örn. 12.50 üzerinde %10 → 11.25) yukarıdaki integer division hatası testte yakalanırdı.