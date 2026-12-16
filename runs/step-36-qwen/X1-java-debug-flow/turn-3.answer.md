Üç adımlı yapacağım: önce müşteri senaryosunu yakalayan testi ekleyip eski kodla çalıştıracağım (testin gerçekten hatayı yakaladığını görmek için), sonra düzeltmeyi yapıp testleri tekrar koşturacağım.

Test eklendi; `out/` zaten `.gitignore`'da. Şimdi yeni testi henüz düzeltilmemiş kodla çalıştırıp hatayı yakaladığını doğruluyorum.

Test, eski kodda tam müşteri belirtisini verdi: `expected 50.75, got 59.7`. Şimdi düzeltmeyi uyguluyorum.

Testler geçti. Bellekteki açık hata kaydını güncel duruma getireyim.

Tamamdır. Yapılanlar ve sonuçlar:

## Değişiklikler (2 dosya)

1. **`src\siparis\Kalem.java`** — asıl düzeltme: `tutar()` içindeki `indirimYuzde / 100` → `indirimYuzde / 100.0`. Tek karakterlik değişiklikle bölme artık kayan noktalı; %1–99 indirimler gerçekten uygulanıyor.
2. **`test\siparis\SiparisTest.java`** — müşteri senaryosunu birebir kapsayan regresyon testi eklendi:
   ```java
   Urun kitap = new Urun("Kitap", 19.90);
   esit(50.75, new Siparis().ekle(kitap, 3, 15).toplam(), "discounted books (3 x 19.90, 15% off)");
   ```

## Test sonuçları

**Düzeltmeden önce** (testin hatayı gerçekten yakaladığını doğrulamak için):
```
FAIL discounted books (3 x 19.90, 15% off): expected 50.75, got 59.7
1 test(s) failed
```
Eski kodun verdiği 59,7, müşterinin özetinde gördüğü değerin aynısı — test tam belirtiyi yakalıyor.

**Düzeltmeden sonra:**
```
ok   two pens
ok   pens and a notebook
ok   discounted books (3 x 19.90, 15% off)
ok   an empty order
all tests passed
```

Geçerliden doğrulamalı (red-green) gidildi; mevcut dört testin tamamı geçiyor. Merak ettiğiniz nokta da netleşti: 50,745 yarım-kuruş sınırında olsa da düzeltme sonrası `toplam()` bu satırı **50,75** olarak hesaplıyor — müşterinin beklentisiyle birebir uyumlu.

## Hâlâ açık kalanlar (istemediğiniz için dokunmadım)

- Para hâlâ `double`; kalıcı kesinlik için `BigDecimal` veya kuruş bazlı `long` düşünülmeli.
- `ozet()` satırları ayrı yuvarlayıp gösteriyor, `toplam()` en sonda tek yuvarlıyor — uç durumlarda satır toplamları ile Toplam 1 kuruş fark edebilir.

İsterseniz bu ikisini de ele alacak bir iyileştirme yapabilirim.