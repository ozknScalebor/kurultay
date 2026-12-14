KDV hesaplamasını ve mevcut test yapısını inceleyip hatayı düzelteceğim; ardından 1000 TL ve %20 KDV için 1200 TL sonucunu doğrulayan bir test ekleyip tüm testleri çalıştıracağım.

Düzeltme tamamlandı.

**Hata:** `Fatura.kdv(long net)` içinde yüzde hesabı `net * kdvYuzde / 1000` ile yapılıyordu; yüzde için bölen `100` olmalı. Bu yüzden 1000 TL + %20 KDV, 200 TL yerine 20 TL KDV olarak hesaplanıyor ve toplam 1020 TL çıkıyordu.

**Yapılan değişiklikler:**
- `src/fatura\Fatura.java`
  - `return net * kdvYuzde / 1000;` satırı `return net * kdvYuzde / 100;` olarak düzeltildi.
- `test/fatura\FaturaTest.java`
  - Hatayı yakalayan yeni kontrol eklendi:
    `f.kdvDahil(1000)` sonucunun tam olarak `1200` olması bekleniyor; değilse `AssertionError` fırlatılıyor.

**Doğrulama:**
- Derleme çalıştırıldı: `javac -encoding windows-1254 -d out src/fatura/*.java test/fatura/*.java`
- Testler çalıştırıldı: `java -cp out fatura.FaturaTest`
- Tüm testler geçti.
- Dosyaların Windows-1254 kodlaması ve CRLF satır sonları korunarak değiştirildi.