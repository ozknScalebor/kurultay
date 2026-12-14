Düzeltmeleri uyguluyorum: indirim hesabını kuruş tabanlı (long) HALF_UP yuvarlamaya çevireceğim, toplamı yuvarlanmış satır tutarlarının toplamı yapacağım ve müşterinin senaryosunu yakalayan regresyon testlerini ekleyeceğim.

İki düzenleme eşleşmedi (muhtemelen satır sonu/boşluk farkı); test dosyası düzenlendi. İlgili bölümleri satır sınır karakterleriyle birlikte görüp tekrar deneyeceğim:

Karmaşık tırnaklama cmd'de bozuldu; küçük bir PowerShell betiği yazıp çalıştırıyorum:

Nedeni netleşti: kaynak dosyalar **CRLF** satır sonları kullanıyor (SiparisTest muhtemelen LF — o yüzden oradaki düzenleme tuttu), `edit` aracı birebir eşleşemedi. Satır sonlarını ve kodlamayı (UTF-8/CP1254 tespitiyle) birebir koruyan bir PowerShell betiğiyle düzeltmeyi uygulayacağım. Eklenen yeni yorumları bilinçli olarak yalnızca ASCII tutuyorum ki kodlama riski olmasın:

Düzeltmeler uygulandı; kodlama (UTF-8, BOM'suz) ve CRLF satır sonları korundu. Test dosyasındaki önceki düzenlemenin karışık satır sonlarını da CRLF'e eşitledim. Şimdi derleyip testleri çalıştırıyorum ve müşteri senaryosunun özet çıktısını da alıyorum:

Bir test beklentim yanılmış — bu da aslında ilginç bir bilgi verdi: `4.975` ondalık yazımı double olarak 4.97499… diye saklandığından kuruşa çevirme 497 kuruş (4,97) üretiyor; ben testte 498 (4,98) varsaymıştım. Önemli olan tutarlılık değişmezini koruyan versiyon: toplam, **görüntülenen yuvarlanmış satırların toplamına** eşit olmalı (bunu koddan türetip öyle test edeceğim; eski kodda bu değişmez gerçekten bozuluyordu). Testi düzeltiyorum:

Tamamlandı — tüm testler geçiyor ve müşterinin senaryosu artık doğru. Özet:

## Yapılan değişiklikler

**`src/siparis/Kalem.java`** — asıl hata düzeltildi:
- Yeni `kurusTutar()` metodu: hesap artık kuruş cinsinden `long` ile yapılıyor ve satır bazında **half-up** yuvarlanıyor (`(brutKurus * (100 - indirimYuzde) + 50) / 100`). `15 / 100` tam sayı bölmesi tuzağı ortadan kalktı; indirim artık gerçekten uygulanıyor.
- `tutar()` bu kuruş değerini döndürüyor (satır tutarı artık her zaman kuruşa yuvarlanmış).

**`src/siparis/Siparis.java`** — ikincil hata düzeltildi:
- `toplam()` artık satırların kuruş değerlerini toplayıp sonunda tek bir kuruşa bölüyor. Böylece **özetteki Toplam satırı her zaman görünen satırların toplamına eşit** (eskiden ham değerler ayrı yuvarlandığı için 1 kuruş kayılabiliyordu).

**`test/siparis/SiparisTest.java`** — 5 yeni regresyon testi:
- Müşterinin senaryosu: 19,90 × 3, %15 → satır **50,75** ve toplam **50,75** (eski kodda 59,70 çıkardı)
- %50 indirim → 6,25; %100 indirim → 0,00
- Toplam = yuvarlanmış satırların toplamı değişmezi (eski kodda bu test düşerdi)

## Test sonucu

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   customer case: 19.90 x 3 with 15% off, line
ok   customer case: 19.90 x 3 with 15% off, total
ok   50% discount
ok   100% discount
ok   total equals sum of rounded lines
all tests passed
```

Müşterinin senaryosunun özet çıktısı artık:

```
Kitap        x3      50.75 TL
Toplam               50.75 TL
```

## Notlar

- Dosyaların kodlaması (UTF-8, BOM'suz) ve CRLF satır sonları birebir korundu; kaynak kodda İngilizce yorum stili de sürdürüldü.
- Küçük bir tespit: tutarlılık testindeki 4,975 TL'lik örnek fiyat, double olarak 4,97499… diye saklandığından kuruşa 497 (4,97) olarak yuvarlanıyor. Bu yüzden testi sabit 9,96 yerine "toplam = görünen satırların toplamı" değişmezini doğrulayacak şekilde yazdım; bu, eski hatayı da güvenle yakalayan sürüm. Gerçek hayatta satır fiyatlarının zaten kuruşla sınırlı olması gerekir; isterseniz `Urun` kurucusuna bunu denetleyen bir kontrol de ekleyebilirim.