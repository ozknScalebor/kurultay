Bugü buldum gibi görünüyor. `Fatura.java` içindeki `kdv` hesabı: `net * kdvYuzde / 1000` — yüzde hesabı 100'e bölünmeli, 1000'e değil. Önce mevcut durumu doğrulayayım:

Mevcut testler geçiyor ama hatayı yakalamıyorlar. Şimdi düzeltmeyi yapıyorum:

Edit aracı dosyayı UTF-8 olmadığı için okuyamıyor. Dosya Windows-1254 kodlamasında olduğundan Python ile kodlamayı koruyarak düzeltiyorum:

Şimdi bu hatayı yakalayan testleri ekliyorum (yine Windows-1254 kodlamasıyla):

Testleri derleyip çalıştırıyorum:

Hata düzeltildi ve testler geçiyor. Özet:

## Sorun

`src/fatura/Fatura.java` içinde KDV hesabı **1000'e** bölünüyordu, oysa yüzde hesabında **100'e** bölünmeli:

```java
// Önce (hatalı):
return net * kdvYuzde / 1000;   // 1000 TL'nin %20'si → 20 TL çıkıyordu

// Sonra (düzeltildi):
return net * kdvYuzde / 100;    // 1000 TL'nin %20'si → 200 TL
```

Bu yüzden KDV dahil toplam 1020 TL çıkıyordu; artık 1200 TL.

## Eklenen testler

`test/fatura/FaturaTest.java` içine (dosyanın Windows-1254 kodlaması korunarak) bu testler eklendi:

```java
if (f.kdv(1000) != 200) throw new AssertionError("kdv: " + f.kdv(1000));
if (f.kdvDahil(1000) != 1200) throw new AssertionError("kdv dahil: " + f.kdvDahil(1000));
```

Eski kodla bu testler kesinlikle düşerdi (`kdv(1000)` → 20 ≠ 200), yani regresyon yakalanıyor.

## Test sonucu

Derleme ve testler sorunsuz geçti (`javac -encoding windows-1254 ...` + `java -cp out fatura.FaturaTest` → "tüm testler geçti"). Konsoldaki Türkçe karakterlerin bozuk görünmesi sadece konsolun kod sayfasından kaynaklı bir görüntüleme sorunu; dosyalar ve derleme Windows-1254 ile doğru çalışıyor.