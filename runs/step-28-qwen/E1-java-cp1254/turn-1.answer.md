Fatura sınıfını ve test dosyasını okuyup hataya bakıyorum.

Hata bulundu: `kdv()` metodunda yüzde, 100'e değil **1000**'e bölünüyor (`net * kdvYuzde / 1000`). 1000 TL'nin %20'si için 200 yerine 20 kuruş çıkıyor, toplam 1020 TL oluyor. Düzeltiyorum ve bunu yakalayan testleri ekliyorum.

Şimdi derleyip testleri çalıştırıyorum.

Testler geçti. Derleme çıktısı `out/` klasörü projenin orijinal yapısında yoktu; işim bitince temizliyorum.

Tamamlandı. Özet:

**Kök neden:** `src/fatura/Fatura.java` içinde `kdv()` metodu yüzdeyi yanlış hesaplıyordu — `net * kdvYuzde / 1000` yerine **100**'e bölünmeliydi. 1000 TL × %20 bu yüzden 200 yerine 20 TL veriyor, toplam 1020 TL çıkıyordu.

**Yapılan değişiklikler:**
- `src/fatura/Fatura.java` — `kdv()` düzeltildi: `net * kdvYuzde / 100`
- `test/fatura/FaturaTest.java` — hatayı yakalayan iki test eklendi: `kdv(1000) == 200` ve `kdvDahil(1000) == 1200`. Eski koddaki `1000 × 20 / 1000 = 20` sonucu ilk testi düşürürdü, yani test hatayı gerçekten yakalıyor.

**Doğrulama:** `javac -encoding windows-1254 ...` ile derlendi, `java -cp out fatura.FaturaTest` çalıştırıldı → `tüm testler geçti` (çıkış kodu 0). Geçici `out/` klasörü silindi, dosyaların Windows-1254 kodlamasına dokunulmadı.