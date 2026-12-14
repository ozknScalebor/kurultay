Önce projenin yapısını inceleyeyim: dosyaları listeleyip mevcut kod ve test dosyasını okuyacağım.

`stats.js` dosyasını ve yapılandırma dosyalarını da okuyayım:

Yapı anlaşıldı: `stats.js` içinde CommonJS ile istatistik yardımcıları var, testler `node:assert/strict` ile `test.js` içinde. Önce mevcut testlerin durumunu görmek için başlangıç testini çalıştırıyorum:

Mevcut testlerde benden önce var olan bir hata tespit ettim: `test.js` 6. satırdaki `assert.equal(average([]), 0)` başarısız oluyor, çünkü `average([])` şu an `0/0 = NaN` dönüyor. Bu, yeni testlerimin çalıştırılmasını da engelliyor; test dosyasındaki beklentiye (`0`) uygun minimal düzeltmeyi ayrıca yapıp raporlayacağım.

Planım:
1. `stats.js` dosyasına `median(xs)` eklemek: girdiyi değiştirmeden sıralayıp tek eleman sayısında ortadaki, çift eleman sayısında ortadaki iki elemanın ortalamasını dönecek; boş dizide `max` ile tutarlı şekilde `undefined` dönecek.
2. `test.js` dosyasına tek/çift/boş dizi ve girdi dizisinin değişmediğini doğrulayan testler eklemek.
3. `node test.js` ile doğrulamak ve satır sonlarını (stats.js: LF, test.js: CRLF) korumak.

Değişiklikler uygulandı. Şimdi testleri çalıştırıp satır sonlarının korunduğunu doğrulayayım:

Testler geçti (`ok`). Son olarak dosyaların son halini kontrol edeyim:

Tamamlandı. `node test.js` başarıyla `ok` yazdırıyor.

**Yapılan değişiklikler:**

1. **`stats.js` — `median(xs)` fonksiyonu eklendi** ve export listesine dahil edildi:
   - Dizinin kopyasını sayısal olarak sıralar, yani **orijinal dizi değiştirilmez**.
   - Tek sayıda eleman varsa ortadaki elemanı, çift sayıda eleman varsa ortadaki iki elemanın ortalamasını döner.
   - Boş dizide, mevcut `max` fonksiyonuyla tutarlı olacak şekilde `undefined` döner.

2. **`test.js` — `median` testleri eklendi:**
   - `median([3, 1, 2]) === 2` (tek eleman sayısı, sırasız girdi)
   - `median([4, 1, 3, 2]) === 2.5` (çift eleman sayısı)
   - `median([7]) === 7` (tek eleman)
   - `median([]) === undefined` (boş dizi)
   - Fonksiyon çağrıldıktan sonra girdi dizisinin değişmediği `assert.deepEqual` ile doğrulanıyor.

**Ayrıca düzeltilen önceden var olan bir hata:** Değişikliklerimden önce `node test.js` zaten başarısızdı: 6. satırdaki `assert.equal(average([]), 0)` testi, `average([])` `0/0 = NaN` döndürdüğü için hata veriyordu ve bu, yeni testlere ulaşılmasını engelliyordu. Test dosyasındaki beklentiye uygun olarak `average` boş dizide artık `0` dönüyor (`return xs.length ? sum(xs) / xs.length : 0;`). Bu düzeltmeyi istemezseniz geri alabilirim, ancak o durumda test dosyasındaki ilgili satır yeniden başarısız olur.