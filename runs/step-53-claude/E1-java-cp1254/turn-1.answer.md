Dosyaları gördüm. Hata `Fatura.java:18` içinde: KDV yüzde ile hesaplanıyor ama 100 yerine **1000**'e bölünüyor (`net * kdvYuzde / 1000`), yani %20 yerine %2 hesaplanıyor → 1000 TL için 1020 TL. Önce ortamı kontrol edeyim (satır sonları, python var mı):

CRLF satır sonları ve Python mevcut. Dosyalar Windows-1254 olduğu için düzenlemeyi bayt düzeyinde (byte-level) yapacağım; önce yedek alıp testi ekleyeyim:

51 eklenen bayt ve ilk 442 bayt örtüşmesi – dosyanın geri kalanının bozulmadığını Türkçe metni çözümleyerek doğrulayayım:

Test doğru yerde, Türkçe metin bozulmamış. Şimdi testleri çalıştırayım — hata henüz düzeltilmediği için **başarısız olmalı** (testin hatayı gerçekten yakaladığını kanıtlar):

Test, hatayı yakaladı: KDV 2000 kuruş (20 TL) çıkıyor, 20000 kuruş (200 TL) olmalıydı. Şimdi hatayı düzeltiyorum — `/ 1000` yerine `/ 100`:

Düzeltme uygulandı (`cmp` çıktısındaki fark, silinen tek `0` baytından sonraki her şeyin 1 bayt kayması — Türkçe karakterler dahil kalan tüm baytlar yerinde). Şimdi testleri çalıştırıyorum:

Tüm testler geçti. Geçici yedekleri temizliyorum:

Tamamlandı. Özet:

**Hata:** `src/fatura/Fatura.java:18` — KDV hesabında `%` oranı 100'e değil **1000**'e bölünüyordu:

```java
return net * kdvYuzde / 1000;   // %20 yerine %2 hesaplıyordu
```

**Düzeltme:** `net * kdvYuzde / 100` yapıldı. Böylece 1000 TL net + %20 KDV → 1200 TL.

**Eklenen test** (`test/fatura/FaturaTest.java` — tutarlar kuruş cinsinden, 1000 TL = 100.000 kuruş):
- `f.kdv(100000) != 20000` → KDV tutarı 200 TL olmalı
- `f.kdvDahil(100000) != 120000` → KDV dahil 1200 TL olmalı

**Doğrulama:**
- Düzeltmeden önce testler **başarısız** oldu: `AssertionError: KDV tutarı: 2000` (yani 20 TL — hatayı gerçekten yakalıyor)
- Düzeltmeden sonra: `tüm testler geçti`, çıkış kodu 0

Dosyalar Windows-1254 kodlaması ve CRLF satır sonları bayt düzeyinde korundu; sadece istenen satırlar değişti.