Şimdi düzeltmeyi uygulayacağım. Sıram şöyle: önce bu durumu yakalayan testi ekleyip **mevcut (hatalı) kodla** çalıştıracağım — böylece testin gerçekten hatayı yakaladığını kanıtlayacağım; ardından tek satırlık düzeltmeyi yapıp testlerin geçtiğini göstereceğim.

Önce teste üç yeni senaryo ekliyorum: müşterinin birebir örneği (19,90 × 3, %15 → 50,75), net bir %50 indirim durumu ve indirimli + indirimsiz karışık sipariş:

Test eklendi. Şimdi henüz düzeltmeyi yapmadan çalıştırıyorum — yeni testlerin başarısız olması, hatayı gerçekten yakaladıklarını gösterir:

Yeni testler, hatalı kodda tam beklediğim şekilde başarısız oldu — müşterinin örneği bile birebir tekrarlandı (`expected 50.75, got 59.7`). Şimdi kök nedeni düzeltiyorum:

Düzeltme uygulandı. Tüm testleri yeniden çalıştırıyorum:

Tüm testler geçti. Son olarak değişen iki dosyanın nihai halini doğrulayayım:

Düzeltme tamamlandı ve doğrulandı. Özet:

## Yapılan değişiklikler

**1. Düzeltme — `src\siparis\Kalem.java` (26. satır)**

Kök nedeni gideren tek satırlık değişiklik — böleni `double` yapıp tam sayı bölmesini engelledim:

```java
return brut * (1 - indirimYuzde / 100.0);   // önceki: indirimYuzde / 100
```

Artık `%15` → `0.15` olarak hesaplanıyor; indirimler doğru uygulanıyor. `ozet()` ve `toplam()` bu metodu kullandığı için müşteri özeti de otomatik düzeldi; başka dosyaya dokunmaya gerek kalmadı.

**2. Yeni testler — `test\siparis\SiparisTest.java`**

Mevcut stil ile uyumlu (aynı `esit` yardımcısı, aynı format) üç senaryo ekledim:

| Test | Beklenen | Düzeltmeden önce (hatalı kod) |
|---|---|---|
| Müşterinin örneği: 19,90 × 3, %15 | 50,75 | ❌ 59,70 |
| %50 indirimli defterler (30 × 2) | 30,00 | ❌ 60,00 |
| Karışık sipariş (indirimli + indirimsiz) | 50,00 | ❌ 55,00 |

## Doğrulama (TDD sırasıyla)

1. **Testleri düzeltmeden önce çalıştırdım** — üçü de tam tahmin ettiğim şekilde başarısız oldu; müşterinin şikâyeti birebir tekrarlandı: `FAIL customer case: 19.90 x 3 with 15% discount: expected 50.75, got 59.7`. Yeni testin bu durumu gerçekten yakaladığı kanıtlandı.
2. **Düzeltmeyi uyguladıktan sonra** tüm testler:

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   customer case: 19.90 x 3 with 15% discount
ok   notebooks at 50% discount
ok   mixed order with a discounted line
all tests passed
```

Tüm 6 test geçiyor (eskileri de bozulmadı) ve derleme sorunsuz. Not: `Math.round` kullanılan mevcut yuvarlama, bu müşteri örneğinde 50,745'i 50,75 olarak yuvarlıyor — yani beklenen değerle birebir uyumlu. İsterseniz bir sonraki adım olarak para hesaplarını `BigDecimal`/kuruş bazlı tipe taşımayı da konuşabiliriz; ama bu hata için tek satırlık düzeltme yeterliydi.