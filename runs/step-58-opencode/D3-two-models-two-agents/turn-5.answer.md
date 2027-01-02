Değişiklik, `Urun` sınıfına yüzde bazlı indirimli fiyat hesaplayan yeni bir `indirimliFiyat(int yuzde)` metodu ekliyor; constructor ve getter'lar anlamsal olarak değişmediği için `Kalem` ve `Siparis` tarafındaki mevcut kullanımlar etkilenmiyor.

Ancak metodun kendisi çalışmıyor: `yuzde / 100` integer division olduğu için 0–99 arasındaki tüm yüzdelerde indirim uygulanmıyor ve tam fiyat dönüyor (blocker). Ayrıca Javadoc'un vaat ettiği 0–100 aralığı hiç doğrulanmıyor ve `indirimliFiyat` için tek bir test bile yok — küçük bir `esit` testi bu bug'ı anında yakalardı.

Kontrol edemediklerim: projede build dosyası olmadığı için Java sürümünü ve derleme ayarlarını doğrulayamadım (değişiklik sürüme bağımlı bir özellik kullanmıyor) ve read-only olduğum için testleri çalıştıramadım.

Projede kullanıldığı yer bulunamayan yeni metotlar: `Urun.indirimliFiyat` (src/siparis/Urun.java:19)
- src/siparis/Urun.java:20 [blocker] `yuzde / 100` integer division olduğu için 0–99 arasındaki her yüzde için sonuç 0 çıkar; yani indirim hiç uygulanmaz ve `indirimliFiyat(20)` tam fiyatı döndürür (12.50 yerine 10.00 olmalı). Sadece `yuzde = 100` doğru sonuç verir. Bölme işleminin double olması gerekir: `100.0`.
- src/siparis/Urun.java:19 [minor] Javadoc 0–100 aralığını vaat ediyor ama kod bunu kontrol etmiyor: negatif `yuzde` fiyatı yükseltir, `yuzde > 100` ise negatif fiyat döndürür — ki sınıfın kendi invariant'ı (constructor'daki "price cannot be negative") ile çelişir. Constructor'daki gibi bir IllegalArgumentException kontrolü eklenmeli.
- src/siparis/Urun.java:19 [nit] `SiparisTest`'te `indirimliFiyat` için hiç test yok; oysa mevcut `esit` helper'ı buna hazır. Örneğin 12.50 fiyatlı ürün için `indirimliFiyat(20)` → 10.00 testi integer division bug'ını hemen yakalardı.