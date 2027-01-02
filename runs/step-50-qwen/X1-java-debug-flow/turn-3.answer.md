Önce projenin mevcut durumunu kontrol edip (ör. `out/` klasörü var mı), sonra önce testi ekleyip çalıştırarak hatayı yakaladığını göstereceğim, ardından düzeltmeyi yapıp testleri geçireceğim.

`out/` gitignore'lu ve şu an yok; test komutunun standart çıktısı olarak orada kalacak. Önce yakalayan testi ekliyorum (henüz düzeltme yok) ve çalıştırıp testin hatayı yakaladığını göstereceğim.

Test tam müşteri senaryosunu yakaladı (`FAIL three books, 15% line discount: expected 50.75, got 59.7`). Şimdi asıl düzeltmeyi uyguluyorum.

Düzeltme tamamlandı ve testler geçiyor. Yaptıklarım:

## Değişiklikler

1. **Düzeltme** — `src/siparis/Kalem.java`: `tutar()` içindeki tamsayı bölmesi giderildi:
   ```java
   return brut * (1 - indirimYuzde / 100.0);   // önce: indirimYuzde / 100
   ```
2. **Testler** — `test/siparis/SiparisTest.java`'ya iki senaryo eklendi:
   - `three books, 15% line discount`: müşterinin raporladığı birebir durum (19,90 TL × 3, %15 → 50,75 TL beklenir)
   - `fully discounted line`: %100 indirim sınırı (önceden yalnızca tesadüfen doğru çalışıyordu)

## Test sonucu

Düzeltmeden **önce** çalıştırınca yeni test hatayı aynen yakaladı — müşteri şikâyetiyle aynı çıktı:

```
FAIL three books, 15% line discount: expected 50.75, got 59.7
```

Düzeltmeden **sonra** tüm testler geçti:

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   three books, 15% line discount
ok   fully discounted line
all tests passed
```

Not: `out/` klasörü, projenin kendi test komutunun gitignore'lu standart çıktısı olarak bırakıldı. İlk mesajda belirttiğim satır/toplam yuvarlama uyuşmazlığı (bazı kombinasyonlarda 1 kuruşluk fark) ayrı konu olarak hâlâ duruyor; istersen onu da ele alırım.