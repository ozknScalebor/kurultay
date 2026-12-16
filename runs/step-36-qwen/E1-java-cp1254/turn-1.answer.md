Önce mevcut `Fatura` uygulamasını ve testleri inceleyip KDV hesaplamasının hatalı yolunu belirleyeceğim; ardından düzeltme, regresyon testi ve verilen komutlarla doğrulama yapacağım.

Hata bulundu: `kdv()` içinde `net * kdvYuzde / 1000` — 1000'e değil 100'e bölünmeli. 1000 net, %20 için 20 kuruş veriyor, dolayısıyla toplam 1020 çıkıyor. Düzeltiyorum ve regresyon testini ekliyorum.

Düzeltme ve test eklendi. Şimdi proje komutlarıyla derleyip testleri çalıştırıyorum.

Testler geçti. Derleme çıktısı `out/` klasörünü oluşturdu; bu geçici bir çıktı olduğu için temizliyorum.

Düzeltildi ve doğrulandı.

**Kök neden:** `Fatura.kdv()` içinde KDV hesabı `net * kdvYuzde / 1000` olarak yazılmış; oran yüzde olduğundan 1000'e değil **100**'e bölünmesi gerekiyordu. 1000 kuruş net, %20 için 20 kuruş KDV üretiyor (1000 + 20 = 1020), doğru değer 200 kuruş KDV (1200) idi.

**Değişiklikler:**
- `src\fatura\Fatura.java` — `kdv(long net)` içinde bölme `/1000` → `/100`
- `test\fatura\FaturaTest.java` — regresyon testi eklendi:
  - `f.kdv(1000)` → 200 olmalı
  - `f.kdvDahil(1000)` → 1200 olmalı (hata öncesi 1020 dönecekti, artık yakalanır)

**Doğrulama:** Projenin komutuyla derleyip çalıştırdım (`javac -encoding windows-1254 ... && java -cp out fatura.FaturaTest`) → çıktı `tüm testler geçti`, çıkış kodu 0. Dosyaların Windows-1254 kodlaması ve satır sonları korundu; geçici `out` klasörü silindi.