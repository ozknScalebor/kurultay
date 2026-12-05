T1 tamamlandı.

**Değişiklikler**
- `stats.js`: `median(xs)` fonksiyonu eklendi ve `module.exports` içine `median` dahil edildi. Davranış: girdi kopyalanı sayısal olarak sıralanır (girdi dizisi mutasyona uğramaz); tek elemanlı/tek sayıda uzunlukta ortadaki eleman, çift sayıda uzunlukta iki ortadaki elemanın aritmetik ortalaması döner; boş dizi için `max` ile aynı tutarlılıkta `undefined` döner.
- `test.js`: `median` import edildi ve mevcut `assert.equal` stiline uygun 4 test eklendi: `median([3,