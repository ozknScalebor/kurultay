Evet, büyük ihtimalle açıklıyor — rakamlar tam örtüşüyor: 19,90 × 3 = 59,70 TL (indirimsiz brüt), yani özette çıkan 59,70, **indirimin hiç uygulanmadığı** brüt tutarın ta kendisi. Yine de somut doğrulama için bu senaryoyu birebir çalıştırıp, düzeltilmiş formülün ne üreteceğine de bakayım (kuruş farkı konusunda emin olmak için):

Evet — bulduğum hata bu durumu **birebir** açıklıyor. Doğrulama sonucu:

## Müşterinin senaryosunun birebir simülasyonu

19,90 TL × 3 adet, %15 indirimli satır ile mevcut kodu çalıştırdım:

```
Kitap        x3      59.70 TL
Toplam               59.70 TL
```

Müşterinin özette gördüğü değerle harfi harfine aynı. Nedeni de tam olarak `Kalem.tutar()` içindeki tam sayı bölmesi:

- Brüt: 19,90 × 3 = **59,70 TL**
- `indirimYuzde / 100` → `15 / 100` = **0** (int / int olduğundan kesir atılır)
- `brut * (1 - 0)` = `brut * 1` = **59,70 TL** → indirim sessizce yok sayılıyor

Yani özette çıkan 59,70, indirimin hiç uygulanmadığı brüt tutar. Müşterinin beklediği 50,75 ise gerçek değer: 59,70 × 0,85 = 50,745 → kuruşa yukarı yuvarlanınca 50,75.

Ayrıca "indirimsiz siparişler doğru" ifadesiyle de tam tutarlı: hata yalnızca **%1–99 arasındaki** indirimleri etkiliyor (%0'da `0/100` zaten 0 olduğundan bir şey değişmiyor). %100 indirim de yanlışlıkla doğru çalışıyor.

## Bir not: 50,75'i üretmek için yuvarlama kuralı önemli

Düzeltilmiş formülü (`/100.0`) ve kuruş tabanlı hesabı da ayrı ayrı çalıştırdım:

```
/100.0 duzeltmesiyle       : ham 50.745  → yuvarlanmış 50.75 ✓
kurus (long) tabanli hesap : 5970 kurus  → 5075 kuruş = 50,75 TL ✓
```

Bu senaryoda ikisi de müşterinin beklediği 50,75'i üretiyor. Dikkat edilecek nokta: 50,745 tam yuvarlama sınırında bir değer — müşterinin beklentisi **HALF_UP (yarı yukarı)** kuralına işaret ediyor. Düzeltme yaparken bu kuralın bilinçli seçilmesi ve satır bazında kuruşa yuvarlanıp toplamın o yuvarlanmış satırlardan hesaplanması (bir önceki mesajdaki 2. öneri) en garanti yol.

Hâlâ hiçbir şeyi değiştirmedim; kaynak kod olduğu gibi duruyor. Onay verirsen düzeltmeleri uygulayabilirim.