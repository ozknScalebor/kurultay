İki yorumu da inceledim; hiçbir dosyayı değiştirmedim. Önce bağlam: MR'daki asıl değişiklik `Kalem.tutar()` içinde `indirimYuzde / 100` → `indirimYuzde / 100.0` (tam sayı bölmesi hatasının düzeltmesi, doğru) ve yeni eklenen `indirimTutari()` metodu (`birimFiyat * adet - tutar()`, hesap olarak doğru).

## Comment 1 – Adet üst sınırı (Ayse)

**Ne istiyor:** `adet > 1000` olduğunda `IllegalArgumentException` fırlatılması; gerekçe olarak toplu siparişlerin ayrı bir akıştan geldiği söyleniyor.

**Değerlendirme:** Buradaki koda uygun ve doğru bir istek. `Kalem` yapıcısı zaten `adet <= 0` için aynı istisnayı aynı üslupta fırlatıyor (`"quantity must be positive"`); üst sınırı da aynı yere, hemen altına bir satır olarak eklemek mevcut desenle birebir örtüşüyor ve doğrulama tek yerde kalıyor (`Siparis.ekle` zaten `Kalem`'e delege ettiği için oraya otomatik yansır, ayrıca kod gerekmez). Tests `adet = 1` ve `2` kullandığından mevcut testler kırılmaz. Küçük notlar:
- "1000'den fazla" dendiği için sınır dahil: `if (adet > 1000) throw new IllegalArgumentException("quantity must not exceed 1000");` — 1000 hâlâ geçerli.
- 1000 sayısının anlamını belli etmek için `MAX_ADET` gibi bir sabit iyi olur; ama sınıfta bugüne kadar sabit kullanılmadığından, sabitsiz düz kontrol de mevcut üsluba uyuyor (sabit tercihe bağlı).
- Bunun tek gerçek riski kapsamı: MR'ın konusu indirim düzeltmesi, adet sınırı ilgisiz bir iş kuralı. Depoda > 1000 adetle çağıran kod yok; ama başka akışlarda (bu depoda görmediğimiz) bu sınıfla büyük adet kullanan varsa davranış değişir. Küçük ve güvenli bir ekleme olduğu için bu MR'a alınmasında sakınca görmüyorum; bir testle birlikte gelirse daha iyi olur.

## Comment 2 – `indirimTutari()` Javadoc (Ayse)

**Ne istiyor:** Yeni metoda bir cümlelik Javadoc.

**Değerlendirme:** Haklı. Sınıfta hesap yapan metot `tutar()` bir cümlelik Javadoc'a sahip (`/** The amount of the line after its discount, in lira. */`); yeni `indirimTutari()` da aynı türde hesap yapan bir metot ve dokumansız kalmış. (Yorumdaki "diğer metotlarında var" ifadesi biraz fazla genel — `urun()`, `adet()`, `indirimYuzde()` getter'larının Javadoc'u yok; ama onlar tek satırlık eriştiriciler, asıl kıyas noktası `tutar()` ve orada dokuman var.) Talep önemsiz maliyetli, tutarlılık kazandıran, tartışmasız doğru bir istek. Aynı üslupta, İngilizce ve tek cümle: örneğin `/** The discount amount of the line, in lira. */`.

---

Comment 1: do – `Kalem` yapıcısına mevcut pozitiflik kontrolünün yanına `adet > 1000` için `IllegalArgumentException` kontrolü eklensin (tercihen `MAX_ADET` sabitiyle ve bir testle).
Comment 2: do – `indirimTutari()`'na `tutar()` ile aynı üslupta tek cümlelik Javadoc yazılsın (örn. "The discount amount of the line, in lira.").