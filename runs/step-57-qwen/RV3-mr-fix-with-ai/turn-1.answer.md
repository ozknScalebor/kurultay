İnceleme için önce MR'daki değişiklikleri ve yorumların değindiği kodu okuyayım.

Şimdi MR'ın tam olarak neyi değiştirdiğini görmek için base ile farkına bakayım.

Kodu ve MR diff'ini inceledim. Önce kısa bir özet: MR iki şey yapıyor — `tutar()` içindeki tam sayı bölmesi hatasını düzeltiyor (`indirimYuzde / 100` → `indirimYuzde / 100.0`; düzeltme doğru, indirim yüzdesi artık toplama yansıyor) ve yeni bir `indirimTutari()` metodu ekliyor (`birimFiyat × adet − tutar()`; aritmetik olarak doğru). Şimdi yorumlara geçiyorum.

## Comment 1 — Adet üst sınırı (1000)

Ayse, `Kalem` kurucusundaki `adet` doğrulamasına üst sınır istiyor: 1000'den fazla adet `IllegalArgumentException` fırlasın; gerekçe olarak toplu siparişlerin ayrı bir akıştan geldiğini söylüyor.

**Değerlendirmem: haklı ve yerinde.** Depoda üst sınır yok; mevcut tek kontrol `adet <= 0`. Değişikliğin tam değindiği yer zaten bu doğrulama bloğu (`src/siparis/Kalem.java` kurucusu), yani MR'ın dokunduğu kodun hemen yanına oturuyor. Projenin üslubuyla da uyumlu: aynı istisna türü, aynı mesaj tarzı (`"quantity must be positive"` → `"quantity must be at most 1000"` gibi İngilizce mesaj). `Siparis.ekle` zaten `Kalem` kurucusuna delege ettiği için tek kontrol her iki giriş noktasını da kapatır. Yapılacak şey:

```java
if (adet <= 0) throw new IllegalArgumentException("quantity must be positive");
if (adet > 1000) throw new IllegalArgumentException("quantity must be at most 1000");
```

İki not: (1) Bu, MR'ın beyan edilen kapsamının (indirim düzeltmesi) ötesinde yeni bir iş kuralı — teknik olarak ayrı bir MR'lık, ama tek satırlık bir kontrol için pratikte aynı MR'da taşınması makul. (2) 1000 eşiği tamamen Ayse'nin verdiği iş bilgisi; depoda doğrulayacak bir şey yok, onun sözüne güveniyoruz. Uygulanırsa projenin sade test geleneğine uygun olarak `SiparisTest`'e bir sınır testi de eklerim.

## Comment 2 — `indirimTutari()` için Javadoc

Ayse, yeni eklenen `indirimTutari()`'na sınıfın diğer metotları gibi bir cümlelik Javadoc istiyor.

**Değerlendirmem: kesinlikle haklı.** `Kalem.java` içinde `tutar()`'ın `/** The amount of the line after its discount, in lira. */` gibi tek cümlelik İngilizce Javadoc'u var; sınıf ve `Urun` metotları da aynı tarzda. MR'ın eklediği yeni public metot bunun dışında kalmış, tutarlılık ihlali bariz. Yapılacak şey tek satır:

```java
/** The discount amount of the line, in lira. */
public double indirimTutari() {
```

Dil İngilizce olmalı (projedeki tüm Javadoc'lar öyle); ayırca `indirimYuzde / 100.0` düzeltmesiyle tutarlı olduğu için `brut − tutar()` formülünü değiştirmeye gerek yok.

---

**Özet:**
- Comment 1: do – `Kalem` kurucusunda `adet > 1000` için `IllegalArgumentException` ekleyip mesajı mevcut İngilizce tarzda yazayım ve `SiparisTest`'e bir sınır testi koyayım.
- Comment 2: do – `indirimTutari()` üstüne tek cümlelik İngilizce Javadoc ekleyeyim (`/** The discount amount of the line, in lira. */`).

Hangilerini yapacağımı seçin; onaylamadıklarını hiç dokunmadan bırakıyorum.