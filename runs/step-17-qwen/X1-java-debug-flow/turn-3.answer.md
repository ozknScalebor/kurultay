İki dosyada değişiklik yapacağım: `Kalem.tutar()` içindeki tamsayı bölmeleri ve müşteri senaryosunu yakalayan indirim testleri. Sonra projenin test komutunu çalıştıracağım.

Değişiklikler tamam. Şimdi projenin test komutunu çalıştırıyorum.

Testler geçti. Proje belleğindeki "düzeltme henüz uygulanmadı" kaydı artık güncel değil; dosyayı okuyup güncelliyorum.

Düzeltme tamamlandı ve tüm testler geçti.

## Yapılan değişiklikler

**1. Hata düzeltmesi — `src\siparis\Kalem.java`, `tutar()`**

```java
return brut * (1 - indirimYuzde / 100.0);   // önceden: indirimYuzde / 100
```

Tamsayı bölmesi yerine ondalıklı bölme; böylece 1–99 arası tüm indirimler artık uygulanıyor.

**2. Regresyon testleri — `test\siparis\SiparisTest.java`**

Müşteri vakası dahil dört indirim senaryosu eklendi:

| Test | Beklenen |
|---|---|
| 19,90 TL × 3, %15 indirim (müşterinin vakası) | 50,75 TL |
| 12,50 TL × 2, %20 indirim | 20,00 TL |
| 12,50 TL × 2, %99 indirim | 0,25 TL |
| 12,50 TL × 2, %100 indirim | 0,00 TL |

## Test sonucu

`javac -d out src\siparis\*.java test\siparis\*.java && java -cp out siparis.SiparisTest`:

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   three books at 15% off   ← müşterinin 59,70 TL gördüğü vaka, artık 50,75
ok   two pens at 20% off
ok   two pens at 99% off
ok   two pens at 100% off
all tests passed
```

**7/7 geçti.** Müşterinin raporladığı senaryo (Kitap ×3 %15 → 50,75 TL) artık doğru hesaplanıyor ve regresyon testiyle koruma altında.

## Not

Bilinçli olarak dokunmadığım konu: `ozet()`'teki satır-bazlı yuvarlama ile `toplam()`'ın tek seferlik yuvarlaması arasındaki kuruş farkı (çok satırlı, kuruş altı kesir üreten siparişlerde görünebilir). Bu, örneğin şikâyetini açıklamıyordu ve kapsamın dışında kaldı; isterseniz ayrı bir iş olarak ele alabiliriz.