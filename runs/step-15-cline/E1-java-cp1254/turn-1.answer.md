İnceleyip düzelteceğim. Önce projedeki dosyalara bakayım.

## Plan

1. **Hata teşhisi**: `Fatura.kdv()` içinde KDV, `%` yerine **binde** hesaplanıyor: `net * kdvYuzde / 1000`. net=1000, %20 → 1000×20/1000 = 20 → toplam 1020. Doğrusu `/ 100` olmalı (→ 200 KDV, 1200 toplam). Belirti birebir uyuşuyor.
2. **Düzeltme**: `kdv()` metodunda böleni `1000` → `100` yapmak.
3. **Test**: `FaturaTest` içine %20 oranla `kdv(1000) == 200` ve `kdvDahil(1000) == 1200` doğrulamaları eklemek (hata geri gelirsea test kırmızı olur).
4. **Kodlama koruması**: Dosyalar Windows-1254 + CRLF olarak kaydedilmiş; `apply_patch`/UTF-8 yazımı Türkçe karakterleri bozacağı için düzenlemeyi PowerShell'de `Encoding 1254` ile yapacağım ve 1254 dışı bayt (0xC3) sayısını önce/sonra karşılaştıracağım.
5. **Doğrulama**: Verilen komutlarla derleyip testleri çalıştıracağım.

Önce baseline: mevcut testler ve bayt sayımı.

Baseline tamam: mevcut testler geçiyor, iki dosyada da UTF-8 kalıntısı (0xC3 baytı) yok. Şimdi düzeltmeyi ve testi uyguluyorum (Windows-1254 kodlamasıyla, CRLF koruyarak).

Test dosyası güncellendi; ilk komutta `$enc=` yerine `enc=` yazmışım (yazım hatası). Fatura.java düzeltmesini doğru komutla tekrar çalıştırıyorum.

İki düzenleme de tamam. Şimdi dosya içeriklerini, kodlama bütünlüğünü ve testleri doğruluyorum.

Testler geçiyor ve kodlama bozulmamış. Ama eklediğim satırlarda biçim hatası var: `System.out.println` satırının girintisi kayboldu (eklemeyi satır ortasından yaptım) ve ilk eklenen satırda girinti fazlası görünüyor. Bayt seviyesinde kontrol edip düzeltiyorum.

Doğrulandı: 9. satırda 16 boşluk, 11. satırda 0 boşluk girinti. İkisini de düzeltiyorum.

Girintiler düzeldi. Şimdi son doğrulama: (1) gerçek testleri çalıştır, (2) yeni testin hatayı gerçekten yakaladığını kanıtlamak için eski hatalı `/1000` kodunu geçici klasörde derleyip çalıştır (AssertionError bekleniyor), (3) dosyaların son halini oku.

Tüm doğrulamalar tamam. Görev bitti — özet aşağıda.

## Yapılanlar

**Hatanın kaynağı** — `src\fatura\Fatura.java`, `kdv()` metodu:
```java
return net * kdvYuzde / 1000;   // HATA: yüzde binde gibi hesaplanıyordu
```
KDV yüzdesi 1000'e bölünüyordu; net 1000 ve %20 için 1000×20/1000 = 20 KDV → toplam 1020 çıkıyordu (raporlanan belirtiyle birebir aynı).

**Düzeltme** (`D:\a\_temp\run-work\java-cp1254\java-cp1254\src\fatura\Fatura.java`, 18. satır):
```java
return net * kdvYuzde / 100;
```
Artık net 1000 ve %20 için KDV 200, KDV dahil toplam **1200**.

**Eklenen test** (`D:\a\_temp\run-work\java-cp1254\java-cp1254\test\fatura\FaturaTest.java`, 9–10. satırlar):
```java
if (f.kdv(1000) != 200) throw new AssertionError("kdv: " + f.kdv(1000));
if (f.kdvDahil(1000) != 1200) throw new AssertionError("kdv dahil: " + f.kdvDahil(1000));
```

## Doğrulama sonuçları

- **Testler geçti**: `javac -encoding windows-1254 ... && java -cp out fatura.FaturaTest` → `tüm testler geçti`, çıkış kodu 0. (Terminal kod sayfası 1254 olmadığı için konsoldaki Türkçe karakterler bozuk görünüyor; dosya baytları doğru.)
- **Testin hatayı yakaladığının kanıtı**: Eski hatalı `/1000` kodunu geçici klasörde tekrar derleyip aynı testi çalıştırdım → `AssertionError: kdv: 20`, çıkış kodu 1. Yani bu test, eski hatayı kırmızıya düşürüyor. Geçici klasör temizlendi.
- **Kodlama korundu**: Düzenlemeler PowerShell'de `Encoding 1254` ile yapıldı (`apply_patch` UTF-8 yazacağı için kullanılmadı). Düzenleme öncesi ve sonrası 0xC3 (UTF-8 kalıntısı) bayt sayısı **0**, CRLF satır sonları tutarlı, girintiler 8 boşluk olarak düzeltildi.

Not: Sınıftaki tutarlar kuruş cinsinden tutuluyor (yorumda `1 TL = 100 kuruş`); ancak yüzde hesabı ölçekten bağımsız olduğundan düzeltme ve test, bildirdiğiniz 1000 → 1200 senaryosunu aynen kapsıyor.