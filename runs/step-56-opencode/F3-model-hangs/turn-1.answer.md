Önce projenin yapısına bakayım.

Basit bir istatistik yardımcı modülü var. Önce mevcut testlerin durumunu göreyim:

İşe koyulmadan önce bir dikkat çeki: test.js'in 6. satırındaki mevcut bir test zaten başarısız. `average([])` fonksiyonu NaN döndürüyor (0/0) ancak test 0 bekliyor. Bu bir mevcut hatadır; median işini yaparken bundan bağımsız olarak `node test.js` başarısız olacaktır.

Anlaşıldı. Şimdi `average`'ı düzeltip `median`'ı ekleyeyim:

Şimdi test.js'e median testlerini yazayım:

Testler geçti. Son halini doğrulayayım:

Tamamlandı, `node test.js` yeşil (`ok`).

**stats.js**
- `median` eklendi: sayıları sıralayıp ortancıyı döner. Tek sayıda eleman ortadaki, çift sayıda ortadaki iki değerin ortalaması. Boş dizide `undefined` (`max` ile tutarlı). Girdi dizisi kopyalanıp sıralandığı için çağıranın dizisi değişmiyor.
- Onayınız üzerine `average` düzeltildi: boş dizide artık `NaN` yerine `0` dönüyor; 6. satırdaki mevcut test artık geçiyor.
- `median`, `module.exports`'a eklendi.

**test.js**
- Median için 4 test eklendi: tek sayıda eleman (`[3, 1, 2] → 2`), çift sayıda eleman (`[4, 1, 3, 2] → 2.5`), tek eleman (`[7] → 7`) ve boş dizi (`[] → undefined`). İlk ikisi aynı zamanda sırasız girdiyle çalıştığını de doğruluyor.