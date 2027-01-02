İki dosyayı da gördüm. Önce mevcut testlerin durumunu kontrol edeyim:

Mevcut durumda önemli bir şey fark ettim: **test paketi benim değişikliğimden önce de kırık** — `test.js:6`'daki `assert.equal(average([]), 0)` başarısız, çünkü `average([])` aslında `NaN` döndürüyor (`0 / 0`). Önce istediğin değişikliği yapayım:

İstediğin değişiklik hazır. Ama `node test.js` hâlâ 6. satırda önceden var olan kırık testte duracağı için, median testlerim paket içinde hiç çalıştırılmıyor. Nasıl ilerleyelim?

`average`'ı boş dizi için 0 döndürecek şekilde düzeltiyorum (aynı dosyadaki `max`'ın stiline uygun olarak):

Tamamlandı, tüm testler geçiyor. Yaptığım değişiklikler:

**`stats.js`** — yeni `median` fonksiyonu eklendi ve dışa aktarıldı:
- Girdiyi değiştirmemek için dizinin kopyasını sıralıyor
- Tek sayıda elemanda ortadaki, çift sayıda ise ortadaki iki değerin ortalamasını döndürüyor
- Boş dizide `max` gibi `undefined` döndürüyor

**`test.js`** — dört test eklendi:
- Sırasız dizi: `median([3, 1, 2])` → `2`
- Çift elemanlı: `median([4, 1, 3, 2])` → `2.5`
- Tek elemanlı: `median([7])` → `7`
- Boş dizi: `median([])` → `undefined`

Ayrıca onayın üzerine, baştan beri kırık olan `test.js:6` sorununu da çözdüm: `average` artık boş dizi için `NaN` yerine `0` döndürüyor.

`node test.js` → `ok` ✅