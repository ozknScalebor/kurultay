`Fatura.java` ve mevcut testi okuyup KDV hesaplama mantığını inceleyeceğim; dosyaların Windows-1254 kodlamasını koruyarak yalnızca ilgili kısmı değiştireceğim.

KDV hesabında hata görünüyor (`/ 1000` kullanılmış). Dosyaların gerçek bayt kodlamasını doğrulayıp düzenleyeceğim; önce `kurultay.config.json` ve dosyaların ham baytlarını kontrol ediyorum.

Baytlar doğrulandı: her iki dosya da gerçekten Windows-1254 + CRLF. Hata net: `kdv()` metodunda `%` oran 100'e değil **1000'e** bölünüyor (1000 TL üzerinden 20 TL KDV → 1020 TL). Şimdi düzeltmeyi ve testi ekliyorum.

Kod düzeltmesi tamam. Şimdi hatayı yakalayan testi ekliyorum (net 1000 TL, %20 → KDV 200, toplam 1200 bekleniyor).

Düzenlemeler tamamlandı. Şimdi kodlamayı ve satır sonlarını doğrulayıp derleyip testleri çalıştırıyorum.

Kodlama ve CRLF korunmuş (0xFD=ı, 0xFE=ş — Windows-1254 doğru). Şimdi derleyip testleri çalıştırıyorum:

Tamamlandı — tüm testler geçti.

**Hatanın nedeni:** `Fatura.kdv()` metodunda oran 100 yerine **1000**'e bölünüyordu; 1000 TL üzerinden %20 KDV 20 TL hesaplanıp toplam 1020 TL çıkıyordu.

**Yapılan değişiklikler:**
- `src/fatura/Fatura.java` — `return net * kdvYuzde / 1000;` → `return net * kdvYuzde / 100;`
- `test/fatura/FaturaTest.java` — Hatayı yakalayan iki doğrulama eklendi:
  - `kdv(1000)` = 200 olmalı (KDV tutarı)
  - `kdvDahil(1000)` = 1200 olmalı (KDV dahil toplam)

**Doğrulama:**
- Bayt düzeyinde kontrol edildi: her iki dosya da Windows-1254 kodlaması ve CRLF satır sonlarıyla korunuyor.
- Derleme + test: `javac -encoding windows-1254 -d out ... && java -cp out fatura.FaturaTest` → `tüm testler geçti`, çıkış kodu 0.