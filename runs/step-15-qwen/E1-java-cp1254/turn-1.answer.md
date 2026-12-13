Fatura kodunu ve mevcut testleri okuyup KDV hesabındaki hataya bakıyorum.

Hata bulundu: `Fatura.java` içinde KDV `%1000`'e değil `%100`'e bölünmeli, kodda `/ 1000` yazıyor (1000 TL × 20 / 1000 = 20 TL KDV → 1020 TL). Dosyalar Windows-1254 kodlamalı olduğu için düzenlemeyi kodlamayı bozmadan, Python ile cp1254 olarak yapıyorum.

Düzeltme uygulandı. Dosyaları kontrol edip testleri çalıştırıyorum.

Dosyalar doğru görünüyor. Şimdi derleyip testleri çalıştırıyorum:

Testler geçti. Geçici düzeltme betiğini temizliyorum:

Tamamlandı.

**Hatanın nedeni:** `Fatura.kdv()` içinde KDV yüzdeye göre `/ 100`'e değil `/ 1000`'e bölünüyordu — `net * kdvYuzde / 1000` yüzünden 1000 TL × %20 = 20 TL KDV çıkıyor, toplam 1020 TL oluyordu.

**Yapılan değişiklikler:**
- `src\fatura\Fatura.java` — `kdv()` artık `net * kdvYuzde / 100` hesaplıyor (1000 TL × %20 → 200 TL KDV, toplam 1200 TL).
- `test\fatura\FaturaTest.java` — Hatayı yakalayan iki test eklendi: `f.kdv(1000) == 200` ve `f.kdvDahil(1000) == 1200`.

Dosyalar Windows-1254 kodlaması korunarak (Python ile cp1254 okuma/yazma) düzenlendi; Türkçe karakterler bozulmadı.

**Doğrulama:** Proje komutuyla derlendi ve testler çalıştırıldı — çıktı `tüm testler geçti`, çıkış kodu 0.