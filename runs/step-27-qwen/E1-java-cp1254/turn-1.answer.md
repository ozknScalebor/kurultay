Fatura.java'yı ve mevcut testleri inceleyip hatayı bulacağım.

Hata net: `kdv()` metodu yüzdeyi **1000**'e bölüyor, **100**'e bölmesi gerekir. 1000 kuruş net, %20 KDV için 20 kuruş yazıyor (toplam 1020), doğru olan 200 kuruş (toplam 1200). Düzeltip bunu yakalayan testi ekliyorum.

Düzeltme ve test eklendi. Şimdi testleri çalıştırıyorum:

Testler geçti. `out` derleme çıktısını temizliyorum:

Tamamlandı. Testler geçti (`tüm testler geçti`, çıkış kodu 0).

**Hata:** `Fatura.kdv()` içinde yüzde hesabı 1000'e bölünüyordu; yüzde olduğu için 100'e bölünmeliydi. Böylece 1000 kuruş net + %20 KDV → 20 kuruş KDV (toplam 1020) hesaplanıyordu, doğrusu 200 kuruş KDV (toplam 1200).

**Yapılan değişiklikler:**
- `src\fatura\Fatura.java` — `kdv()`: `net * kdvYuzde / 1000` → `net * kdvYuzde / 100`
- `test\fatura\FaturaTest.java` — hatayı yakalayan test eklendi: `kdvDahil(1000) != 1200` olduğunda hata fırlatır (eski hatalı kodla 1020 döndüğü için test düşerdi)

Derleme çıktısı `out\` klasörü temizlendi; projede yalnızca istenen değişiklikler kaldı.