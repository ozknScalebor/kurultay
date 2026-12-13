Düzeltiyorum: `Kalem.tutar()` içindeki tamsayı bölmesini düzeltip, müşteri örneğini de kapsayan indirim testlerini ekleyeceğim.

Şimdi projenin derleme ve test komutlarını çalıştırıyorum.

Testler geçti. Projeye ait "açık hata" notu artık güncel değil — düzeltilmiş durumunu yansıtacak şekilde güncelleyeyim.

Düzeltme tamamlandı, testler çalıştı — hepsi geçti.

## Yapılan değişiklikler

**1. Düzeltme — `src\siparis\Kalem.java:24`**

```java
// önce: return brut * (1 - indirimYuzde / 100);     → tamsayı bölmesi, indirim yok sayılıyordu
return brut * (1 - indirimYuzde / 100.0);
```

**2. Testler — `test\siparis\SiparisTest.java`**

Müşteri vakası dahil 5 indirimli senaryo eklendi:

| Senaryo | Beklenen |
|---|---|
| 19,90 TL kitap × 3, %15 (müşteri vakası) | 50,75 TL |
| 30,00 TL defter × 2, %20 | 48,00 TL |
| 12,50 TL kalem × 2, %50 | 12,50 TL |
| %100 indirim | 0,00 TL |
| indirimsiz + indirimli karışık sipariş | 49,00 TL |

## Test sonucu

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   customer case: 3 books at 15% off
ok   20% off two notebooks
ok   50% off two pens
ok   100% off
ok   mixed order: full-price and discounted lines
all tests passed
```

`javac -d out ... && java -cp out siparis.SiparisTest` → çıkış kodu 0, **8/8 test geçti**. Müşterinin örneği artık 50,75 TL üretiyor (kuruş yuvarlaması `Math.round` üzerinden beklendiği gibi çalışıyor).

Not: Para hâlâ `double` ile tutuluyor; bu vakada sorun çıkmadı ama ileride yarım kuruşlu hassasiyet şikayeti gelirse `BigDecimal` veya kuruş bazlı `long` geçişi değerlendirilebilir.