**Kapanış**

Değişiklik, `Urun` sınıfına yüzde bazlı indirimli birim fiyat döndüren `indirimliFiyat(int yuzde)` metodunu ekliyor. Fikir doğru ve sınıfın mevcut stiline uygun; ama olduğu haliyle sesli değil, iki sorun buldum:

1. **Blocker (satır 20):** `yuzde / 100` tamsayı bölmesi; 1–99 arasındaki tüm indirimler 0'a yuvarlanır ve metot indirimsiz fiyat döner. `100.0` yazılması yeterli.
2. **Major (satır 19):** Javadoc'un vaat ettiği 0–100 aralığı doğrulanmıyor; negatif yüzde fiyatı yükseltir, 100'ün üstü negatif fiyat döner. `Kalem` kurucusundaki denetimle aynı sözleşme uygulanmalı.

Kontrol edemediklerim ve notlar: Projeyi derleyip çalıştırmadım (salt okuma); bulgular kodun okunmasından. Yeni metodu covered eden hiç test yok — `SiparisTest`'e 12.50 üzerinden bir %25 vakası konulduğunda bölme hatası anında görünürdü. Ayrıca aynı tamsayı bölmesi deseninin, bu MR'ın dokunmadığı `Kalem.tutar()` içinde (satır 26) zaten var olduğunu gördüm; kapsam dışı olduğu için yorum yazmadım ama ayrı bir düzeltmeyi hak ediyor.
- src/siparis/Urun.java:20 [blocker] `yuzde / 100` iki `int` arasında tamsayı bölmesi olduğu için 1–99 arasındaki her indirimde sonuç 0 olur ve metot indirim uygulamadan `birimFiyat`'ı aynen döner: `new Urun("Kalem", 12.50).indirimliFiyat(50)` 6.25 yerine 12.50 döner. Yalnızca `yuzde = 100` doğru çalışır. Böleni `double` yapın: `100.0`.
- src/siparis/Urun.java:19 [major] Javadoc "discount in percent (0–100)" sözü veriyor ama metot bu aralığı doğrulamıyor: `indirimliFiyat(-10)` fiyatı yükseltir, `indirimliFiyat(150)` negatif fiyat döner. Bu sınıftaki diğer girişler gibi denetlenmeli; `Kalem` kurucusu aynı sözleşmeyi `indirimYuzde` için zaten doğruluyor.